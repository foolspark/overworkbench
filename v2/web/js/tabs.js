// tabs.js — 分頁＝伺服器上 PTY 託管的 claude；PTY 不隨頁面重載而死，重連後 attach 並重播輸出
import { terminalLinks } from './chat-links.js';
import { Terminal } from '/vendor/xterm/lib/xterm.mjs';
import { FitAddon } from '/vendor/addon-fit/lib/addon-fit.mjs';
import { $, h, toast, copyText, debounce, icon, keyHint, IS_MAC } from './util.js';
import { api, bus, wsSend, uploadImage, uploadFile } from './api.js';
import { S, loadConvs, saveAppState, saveSettings, convColor, tabTui } from './store.js';
import { menu } from './ui/layer.js';
import { onContextMenu } from './longpress.js';
import { isAppShortcut } from './keys.js';
import { termPlan, keepRowVisible } from './termshare-map.js';
import { createDropGuard } from './textinput-map.js';
import { logTermInput } from './inputlog.js';
import { readClipboard, readPasteData, pasteErrorText, pasteBody, stripBracket, needsConvert, fitSize, emptyPasteText, uploadFailText, isImageFile, uploadTooBig, fileUploadFailText } from './paste-map.js';
import { showTerm, tabDropOut, insertSlot } from './winmode-map.js';
import { injectPlan, sendNowPlan, newlineKey, nextDraft, runPlan, imagePasteOk } from './tui-map.js';
import { agentBadge } from './agentbadge.js';
import { softKeySeq } from './softkeys-map.js';
import { cursorKeyFor, inputBox, rowStep, colSteps, edgeTarget } from './cursorjump-map.js';
import { createListFx } from './listfx.js';
import { tabState, waitingTitle } from './livestate-map.js';
import { resumeBlocked, resumeBlockedText, agentLabel, exitNotice, LEGACY_AGENT } from './agents-map.js';
import { WIN, takeTerm, loadWinTabs, saveWinTabs, loadMainIds, saveMainIds, hiddenIds, setHidden, canTabOut, requestTabOut, reportTerms, foreignNow, refreshForeign,
  announceTabDrag, announceTabDragEnd, requestTabIn, tabInDone, winEmpty, onForeignTabDrag, onTabMoved } from './winmode.js';

export const T = { tabs: [], active: null };
const pending = new Map(); // start 的 ref → resolve
let refSeq = 0;

export const activeTab = () => T.tabs.find((t) => t.id === T.active) || null;
// 乾淨的 Terminal 分頁（docs/AI/terminal.md）：使用者的 shell，沒有 agent（agent／tui 為 null）、沒有對話存檔（sessionId 永遠 null）
export const isShell = (t) => !!t && t.kind === 'shell';
// sessionId 可以是 null（還沒綁定的 codex 新對話，#81）：null 不是 key，不配對任何分頁
export const tabOf = (sessionId) => (sessionId ? T.tabs.find((t) => t.sessionId === sessionId) || null : null);
const termTheme = () => ({ background: getComputedStyle(document.body).getPropertyValue('--term-bg').trim() || '#12131a', foreground: getComputedStyle(document.body).getPropertyValue('--fg').trim() });

// OSC 8 超連結（claude 輸出的網址）：xterm 預設先 confirm 再 window.open() 開空白頁才填網址，
// Electron 的 setWindowOpenHandler 只看到 about:blank 而擋掉，連結就開不起來。改成帶網址直接開：
// App 內交給主行程轉系統瀏覽器，cc web／遠端裝置開新分頁。只放行 http(s)。
const OSC_LINKS = {
  activate: (_e, uri) => {
    let ok = false;
    try { ok = ['http:', 'https:'].includes(new URL(uri).protocol); } catch { /* 不是網址 */ }
    if (ok) window.open(uri, '_blank', 'noopener');
  },
};

function createTab(info) {
  const se = S.settings;
  const pane = h('div.pane'); $('#terms').append(pane);
  const term = new Terminal({ fontFamily: se.termFont, fontSize: se.termFontSize, cursorBlink: se.termCursorBlink, scrollback: se.termScrollback, theme: termTheme(), allowProposedApi: true, linkHandler: OSC_LINKS });
  term.registerLinkProvider(terminalLinks(term, (event, url) => {
    if (event.button === 0 && !term.hasSelection()) OSC_LINKS.activate(event, url);
  }));
  const fit = new FitAddon(); term.loadAddon(fit); term.open(pane);
  const tab = { ...info, pane, term, fit, busy: false, unread: false, lastPaste: { key: '', at: 0 } };
  T.tabs.push(tab);
  wireInput(tab);
  wireShare(tab);
  keepCompositionInView(term);
  bus.emit('tab-created', tab); // termscroll.js 掛「捲到最下面」按鈕要的捲動／輸出通知
  // 選定的登入方式未就緒、沒開起來的分頁（T-002 R17、AC13.4）：原因在終端裡，這裡多一顆「到設定 → Agent」
  if (info.authBlocked) {
    const ag = info.agent || LEGACY_AGENT;
    pane.append(h('div.auth-blocked', h('span', `${agentLabel(S.agents, ag)} 的登入方式還沒設好，這個分頁沒有啟動。`),
      h('button.primary', { on: { click: (e) => { e.stopPropagation(); import('./ui/settings.js').then((m) => m.openSettings('Agent', { agent: ag, focus: 'account' })); } } }, '到「設定 → Agent」')));
  }
  return tab;
}

// ── 桌面輸入框快速移動游標（#140）──
// 換算在 cursorjump-map.js（依據與 claude 按鍵處理的出處寫在那裡）。只對有 TuiProfile 的 agent 分頁；點擊定位與跳頭尾還要 tui.input.box（claude）。
// 前提：xterm 的游標停在 agent 輸入框的插入點（claude 為了 IME 會把真實游標擺在那裡）。找不到框就不動作。

// 可見畫面的列模型：row(y) 的 y 跟 buffer.cursorY 同一套（從 baseY 起算，與捲動位置無關）
function viewOf(term) {
  const b = term.buffer.active, cache = new Map();
  const row = (y) => {
    if (y < 0 || y >= term.rows) return null;
    if (!cache.has(y)) {
      const line = b.getLine(b.baseY + y), cells = [];
      for (let x = 0; x < term.cols; x++) { const c = line?.getCell(x); cells.push(c ? { ch: c.getChars(), w: c.getWidth() } : { ch: ' ', w: 1 }); }
      cache.set(y, cells);
    }
    return cache.get(y);
  };
  return { row, rows: term.rows, cx: b.cursorX, cy: b.cursorY };
}
const arrows = (tab, id, n) => softKeySeq(id, { appCursor: tab.term.modes.applicationCursorKeysMode }).repeat(n);
const hasBox = (tab) => !isShell(tab) && tabTui(tab)?.input?.box === 'rules';

// 回 true＝攔下了（不交給 xterm）
function cursorKey(tab, what) {
  const tui = tabTui(tab);
  if (!tui || isShell(tab) || !tab.alive) return false;
  if (what === 'lineStart' || what === 'lineEnd') { feed(tab, arrows(tab, what === 'lineStart' ? 'home' : 'end', 1)); return true; }
  if (what === 'killLineStart') { const k = tui.keys?.killLineStart; if (!k) return false; feed(tab, k); return true; }
  // 跳整段開頭／結尾：一步一步上下走到框的第一／最後一列再 Home／End。找不到框（權限詢問、選單…）不攔：送 Home／End 可能動到選單的選項
  if (!hasBox(tab) || tab.moving) return false;
  const v = viewOf(tab.term), box = inputBox(v.row, v.rows, v.cy);
  const tg = edgeTarget(box, what === 'inputStart' ? 'start' : 'end');
  if (!tg) return false;
  moving(tab, async () => { if (await stepRows(tab, box, tg.y)) feed(tab, arrows(tab, tg.then, 1)); });
  return true;
}

// 同一個分頁一次只跑一個移動（等重畫期間不接受新的點擊／跳頭尾）
async function moving(tab, fn) {
  tab.moving = true;
  try { await fn(); } finally { tab.moving = false; }
}

// 送出後等游標離開 from 這一格、而且 agent 重畫完（最後一批輸出之後安靜 QUIET_MS）；逾時游標都沒動回 false。
// 看 onWriteParsed（一批輸出解析完）不看 onCursorMove（重畫中途會經過別的列）；重畫可能分好幾批，所以要等安靜
const QUIET_MS = 40;
function waitMoved(term, from, ms = 500) {
  return new Promise((resolve) => {
    const b = () => term.buffer.active;
    const moved = () => b().cursorX !== from.x || b().cursorY !== from.y;
    let quiet = 0;
    const done = (ok) => { sub.dispose(); clearTimeout(quiet); clearTimeout(limit); resolve(ok); };
    const sub = term.onWriteParsed(() => { clearTimeout(quiet); quiet = setTimeout(() => { if (moved()) done(true); }, QUIET_MS); });
    const limit = setTimeout(() => done(moved()), ms);
  });
}

// 一步一步上下走到第 ty 列：每送一下 ↑↓ 就等重畫、看實際落點再決定下一步（rowStep：到了或再走會出框就停）。回 true＝停在 ty
async function stepRows(tab, box, ty) {
  const b = () => tab.term.buffer.active;
  for (let i = 0; i <= box.bottom - box.top + 2; i++) {
    const from = { x: b().cursorX, y: b().cursorY };
    const dir = rowStep(box, from.y, ty);
    if (!dir) return from.y === ty;
    feed(tab, arrows(tab, dir, 1));
    if (!(await waitMoved(tab.term, from))) return false; // 游標沒動（agent 沒照預期移）：不再送
  }
  return false;
}

// 單擊輸入框把游標移過去：先一步一步 ↑↓ 到那一列，再在同一列按字元數送 ←→（claude 上下移動有目標欄記憶，落點要看重畫後的游標）。
// 只認滑鼠（觸控是捲動與長按選單）、同一點按下放開、沒產生選取。等過雙擊間隔才動，期間再按下就取消（雙擊選字照舊、不先移游標）。
// xterm 內建的 Alt+點擊按格數算（全形字算兩下），有框的分頁關掉改走這裡。
const DBLCLICK_MS = 250;
function wireClickMove(tab) {
  const { term, pane } = tab;
  if (hasBox(tab)) term.options.altClickMovesCursor = false;
  let down = null, pending = 0;
  pane.addEventListener('pointerdown', (e) => {
    clearTimeout(pending); pending = 0;
    down = e.pointerType === 'mouse' && e.button === 0 && !e.shiftKey && !e.ctrlKey && !e.metaKey ? { x: e.clientX, y: e.clientY, t: e.timeStamp } : null;
  }, true);
  pane.addEventListener('click', (e) => {
    const d = down; down = null;
    if (!d || e.detail !== 1 || Math.abs(e.clientX - d.x) > 3 || Math.abs(e.clientY - d.y) > 3 || e.timeStamp - d.t > 500) return;
    if (!hasBox(tab)) return;
    const scr = term.element?.querySelector('.xterm-screen'); if (!scr || scr.classList.contains('xterm-cursor-pointer')) return;
    const r = scr.getBoundingClientRect();
    const col = Math.floor((e.clientX - r.left) / (r.width / term.cols)), srow = Math.floor((e.clientY - r.top) / (r.height / term.rows));
    if (col < 0 || col >= term.cols || srow < 0 || srow >= term.rows) return;
    const vp = term.buffer.active.viewportY;
    pending = setTimeout(() => {
      pending = 0;
      if (term.hasSelection() || tab.moving || !tab.alive || following(tab) || term.modes.mouseTrackingMode !== 'none') return;
      const b = term.buffer.active;
      if (b.viewportY !== vp) return; // 等的期間畫面捲動了：點的那格已經不是原本的字
      clickMove(tab, col, vp + srow - b.baseY);
    }, DBLCLICK_MS);
  });
}

function clickMove(tab, tx, ty) {
  const v = viewOf(tab.term), box = inputBox(v.row, v.rows, v.cy);
  if (!box || ty < box.top || ty > box.bottom) return; // 點在框外
  moving(tab, async () => {
    if (!(await stepRows(tab, box, ty))) return; // 沒走到那一列：不再送左右
    const w = viewOf(tab.term);
    const n = colSteps(w.row(ty), w.cx, tx, box);
    if (n) feed(tab, arrows(tab, n < 0 ? 'left' : 'right', Math.abs(n)));
  });
}

// xterm 把 IME 組字框放在游標處、只往右長；游標靠近右緣時長字串會超出終端（根元素 overflow:clip 會把它裁掉）。
// 超出時把組字框往左挪到貼齊終端右緣；比整個終端還寬就從最左邊開始換行。textarea 跟著搬，IME 候選窗才會貼著組字處。
// xterm 在 compositionupdate、其後的 setTimeout(0)、每次 render 都會重設位置，所以這裡排在它們之後再修。
function keepCompositionInView(term) {
  const ta = term.textarea;
  const view = term.element?.querySelector('.composition-view');
  const screen = term.element?.querySelector('.xterm-screen');
  if (!ta || !view || !screen) return;
  const clamp = () => {
    if (!view.classList.contains('active')) return;
    const max = screen.clientWidth;
    // 組字框所在的 .xterm-helpers 寬度是 0，max-width 撐不開，換行要直接給 width
    view.style.whiteSpace = ''; view.style.width = ''; view.style.height = view.style.lineHeight;
    const left = parseFloat(view.style.left) || 0;
    const w = view.offsetWidth;
    if (w > max) { view.style.left = '0px'; view.style.width = max + 'px'; view.style.whiteSpace = 'normal'; view.style.height = 'auto'; }
    else if (left + w > max) view.style.left = (max - w) + 'px';
    else return;
    ta.style.left = view.style.left; ta.style.width = view.offsetWidth + 'px'; ta.style.height = view.offsetHeight + 'px';
  };
  ta.addEventListener('compositionupdate', () => setTimeout(clamp, 0));
  term.onRender(clamp);
}

// ── 多個前端共用一個終端（#49）──
// PTY 只有一個尺寸，以最近操作的前端（owner）為準；誰是 owner 由伺服器決定（core/termshare.js），這裡只照伺服器推來的 tab.share 做：
// owner（或還不知道）→ 照自己的版面 fit 並送 size，跟只有一個前端時完全一樣；不是 owner → 欄列數設成 PTY 的實際尺寸，不 fit、不送 size，
// 放不下就捲動（.pane.follow），並顯示提示條。接手＝在這裡輸入（伺服器收到輸入時判定，feed／inject 不必知道）、點終端、按提示條的按鈕（送 claim）。
const following = (t) => termPlan(t.share).mode === 'follow';
function wireShare(tab) {
  tab.pane.addEventListener('click', () => { if (following(tab)) wsSend({ t: 'claim', id: tab.id }); });
  // 跟著別人的尺寸、自己放不下全部的列時，游標那一列留在看得到的地方
  tab.term.onWriteParsed(() => { if (!tab.cursorRaf && tab.pane.classList.contains('follow')) tab.cursorRaf = requestAnimationFrame(() => { tab.cursorRaf = 0; keepCursor(tab); }); });
}
function keepCursor(t) {
  const scr = t.pane.querySelector('.xterm-screen'); if (!scr || !t.pane.classList.contains('follow')) return;
  const cellH = scr.offsetHeight / t.term.rows;
  t.pane.scrollTop = keepRowVisible({ cursorTop: t.term.buffer.active.cursorY * cellH, cellH, viewH: t.pane.clientHeight, scrollTop: t.pane.scrollTop });
}
function followTab(t, plan) {
  t.pane.classList.add('follow');
  if (t.term.cols !== plan.cols || t.term.rows !== plan.rows) { try { t.term.resize(plan.cols, plan.rows); } catch { /* */ } }
  t.sentCols = t.sentRows = null; // 變回 owner 時一定要把自己的尺寸送出去
  requestAnimationFrame(() => keepCursor(t));
}
// 伺服器給的狀態（started／replay 的 size、tsize）。不在前景的分頁也要馬上套欄列數：之後的輸出要照 PTY 的欄數排。
function setShare(t, size) {
  const was = following(t);
  t.share = size || null;
  const plan = termPlan(t.share);
  if (t.id === T.active) syncShareBar(); // 先收／放提示條，下面的 fit 才量得到對的高度
  if (plan.mode === 'follow') followTab(t, plan);
  else if (was) {
    t.pane.classList.remove('follow'); t.pane.scrollTop = 0; t.pane.scrollLeft = 0;
    if (t.id === T.active) fitTab(t); // 不在前景的等切過來再 fit（activate）
  }
}
// 提示條只有一條，跟著目前分頁；它佔的高度由 CSS 固定（#terms.sharing .pane.follow 的 top），不必量
let shareBar = null;
function syncShareBar() {
  if (!shareBar) return;
  const t = activeTab(); const plan = termPlan(t && t.share);
  const on = plan.mode === 'follow' && plan.banner;
  shareBar.hidden = !on; $('#terms').classList.toggle('sharing', on);
}
function wireShareBar() {
  shareBar = h('div#sharebar', { hidden: true, role: 'status' },
    icon('monitor'), h('span.msg', '這個對話同時開在另一個裝置上，目前照它的畫面寬度顯示'),
    h('button', { type: 'button', on: { click: () => { const t = activeTab(); if (!t) return; wsSend({ t: 'claim', id: t.id }); if (!document.body.classList.contains('touch')) t.term.focus(); } } }, '改用這個裝置的寬度')); // 觸控裝置不主動聚焦：會叫出螢幕鍵盤、馬上又改一次尺寸
  $('#terms').append(shareBar);
  bus.on('active', syncShareBar);
}

// 所有進 PTY 的輸入都經過 feed。claude TUI 開 bracketed-paste：xterm 原生貼上帶 ESC[200~…ESC[201~，pasteInto 送原始字串，內容同位元組不同。
// 只對「來自剪貼簿」或「帶 bracketed 標記」的輸入做 800ms 去重。不可把一般多字元 onData 當貼上：
// 方向鍵是 escape 序列、IME 組字也是多字元，誤擋會吃掉連按方向鍵／連續組字的第二下。
export function feed(tab, d, fromPaste = false) {
  if (!tab || !tab.alive) return;
  const norm = stripBracket(d);
  if (norm && (fromPaste || d !== norm)) {
    const now = performance.now();
    if (norm === tab.lastPaste.key && now - tab.lastPaste.at < 800) { tab.lastPaste.at = now; return; }
    tab.lastPaste = { key: norm, at: now };
  }
  trackDraft(tab, d);
  wsSend({ t: 'in', id: tab.id, d });
}

// 粗估輸入框裡有沒有還沒送出的草稿，給 inject 決定要不要先送暫存鍵（claude 的 Ctrl+S）。寧可估「有」：
// 漏判＝草稿又黏著指令送出；誤判只多送一個 \x13，輸入框空且沒有暫存時 claude 不做事（實測）。
// 所以 Enter 不清旗標：選單用 Enter 確認、或送出時，claude 都可能把先前暫存的草稿放回輸入框。
// 判斷在 tui-map.js 的 nextDraft（查分頁 agent 的 tui.keys.stash／sendNow）
function trackDraft(tab, d) {
  const prev = tab.lastIn; tab.lastIn = d;
  tab.draft = nextDraft(tab.draft, prev, d, tabTui(tab));
}

function wireInput(tab) {
  const { term, pane } = tab;
  logTermInput(term); // #51 暫時的事件紀錄，?inputlog=1 才開
  const guard = createDropGuard({ send: (d) => feed(tab, d) });
  term.onData((d) => { guard.data(); feed(tab, d); });
  // 補 xterm 丟掉的螢幕鍵盤字元（#51：iOS 注音鍵盤的 keyCode 229 字元〔真機證實〕、推測的全形標點；判斷在 textinput-map.js）。keydown 掛 pane 的 capture 才會早於 xterm 掛在 textarea 的；
  // input 掛 textarea 的 bubble，晚於 xterm 的 capture，xterm 自己送了就不補
  const ta = term.textarea;
  pane.addEventListener('keydown', (e) => { if (e.target === ta) guard.keydown(e); }, true);
  ta.addEventListener('keyup', () => guard.keyup());
  ta.addEventListener('input', (e) => guard.input(e));
  // auto=true：圈選放開時自動複製（靜默、保留選取）；否則依實際成敗提示並清選取
  const copySel = (auto) => {
    const sel = term.getSelection(); if (!sel) return;
    const ok = copyText(sel);
    if (!auto) { if (ok) { toast('已複製'); term.clearSelection(); } else toast('複製失敗，請再試一次', { err: true }); }
  };
  const paste = () => pasteInto(tab);
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    if (isAppShortcut(e)) return false; // 交給全域快捷鍵，不送進 claude
    const ctrl = e.ctrlKey && !e.altKey;
    if (ctrl && (e.key === 'c' || e.key === 'C')) {
      if (e.shiftKey || term.hasSelection()) { e.preventDefault(); copySel(); return false; }
      return true; // 沒選取：照常送 SIGINT
    }
    if (ctrl && (e.key === 'v' || e.key === 'V')) { e.preventDefault(); paste(); return false; }
    // macOS 的 ⌘C／⌘V／⌘A：Cmd 不會送進 PTY，可以直接當複製貼上，不必顧 SIGINT
    if (e.metaKey && !e.ctrlKey && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'c') { e.preventDefault(); copySel(); return false; }
      if (k === 'v') { e.preventDefault(); paste(); return false; }
      if (k === 'a') { e.preventDefault(); term.selectAll(); return false; }
    }
    // macOS 的 ⌘＋←→↑↓⌫、其他平台的 Ctrl+Home／End：xterm 不送或 claude 不認，轉成 agent 認得的鍵（#140，cursorKey）
    const ck = cursorKeyFor(e, { mac: IS_MAC });
    if (ck && cursorKey(tab, ck)) { e.preventDefault(); return false; }
    // xterm 把 Shift+Enter 當一般 Enter 送出；改送 agent 的換行鍵（claude：ESC+CR，同 /terminal-setup 的設法）。agent 沒有換行鍵才交給 xterm
    const nl = newlineKey(tabTui(tab));
    if (nl && e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.isComposing) { e.preventDefault(); feed(tab, nl); return false; }
    // xterm 把 Ctrl+Enter 送成一般 \r，claude 認不出 chat:sendNow；改送它的另一組預設鍵 Ctrl+X Ctrl+S（分兩次送才會被當成和弦）。
    // agent 沒有 sendNow 就送一般 Enter（tui-map.js 的 sendNowPlan）
    if (e.key === 'Enter' && e.ctrlKey && !e.shiftKey && !e.altKey && !e.isComposing) { e.preventDefault(); runPlan(sendNowPlan(tabTui(tab)), (d) => feed(tab, d)); return false; }
    return true;
  });
  wireClickMove(tab);
  pane.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    menu(e.clientX, e.clientY, [
      term.hasSelection() && { icon: 'copy', label: '複製', fn: () => copySel() },
      { icon: 'clipboard-paste', label: '貼上', fn: paste },
      'sep',
      { icon: 'text-select', label: '全選', fn: () => term.selectAll() },
      { icon: 'eraser', label: '清除畫面捲動', fn: () => term.clear() },
    ]);
  });
  // 原生 paste 事件一律攔下、不交給 xterm（xterm 內建會再送一次 → 貼兩份）。
  // 觸控裝置上系統的「貼上」（長按選單、鍵盤上的貼上）只有這條路，沒有 Ctrl+V 配對：由這裡接手貼文字或圖片（#62）。
  // 桌面維持只走 Ctrl+V／右鍵；觸控裝置接實體鍵盤按 ⌘V 時 keydown 已經走 pasteInto，1 秒內的 paste 事件當成同一次。
  pane.addEventListener('paste', (e) => {
    e.preventDefault(); e.stopImmediatePropagation();
    if (!document.body.classList.contains('touch') || Date.now() - lastPasteAt < 1000 || !tab.alive) return;
    const info = {}; const r = readPasteData(e.clipboardData, info);
    if (!r) return void toast(emptyPasteText(info), { err: true, ms: 6000 });
    if (r.images) return void pasteImages(tab, r.images);
    feed(tab, pasteBody(r.text), true);
  }, true);
  pane.addEventListener('mouseup', (e) => { if (e.button === 0 && term.hasSelection()) copySel(true); });
}

// 貼上：Ctrl+V／⌘V、終端右鍵「貼上」、手機鍵列的貼上鍵（#50）共用。讀取與字串包裝在 paste-map.js。
// 要在使用者手勢的處理函式裡同步呼叫（中間不可先 await 別的東西），iOS Safari 才會放行並顯示「貼上」確認泡泡。
// 送出帶 fromPaste：進 feed 的 800ms 去重。讀不到（非安全來源、權限被拒）一律 toast 原因，不靜默失敗。
let lastPasteAt = 0; // 最後一次 pasteInto 的時間：觸控裝置上同一下鍵的 paste 事件不再貼一次
export async function pasteInto(tab) {
  if (!tab || !tab.alive) return;
  lastPasteAt = Date.now();
  let r; const info = {};
  try { r = await readClipboard(navigator.clipboard, info); } catch (e) { return void toast(pasteErrorText(e, { secure: window.isSecureContext !== false }), { err: true, ms: 5000 }); }
  if (!r) return void toast(emptyPasteText(info), { err: true, ms: 6000 });
  if (r.images) return void pasteImages(tab, r.images);
  feed(tab, pasteBody(r.text), true);
}

// claude 不收的圖片格式（iPhone 的 HEIC 等）在瀏覽器端轉成 JPEG、長邊縮到 CONVERT_MAX_EDGE（#62）；png／jpeg／gif／webp 原檔照傳。
// 解不開（這個瀏覽器不支援該格式）就交回原檔，由伺服器回「不支援的圖片格式」
async function toClaudeImage(blob) {
  if (!needsConvert(blob.type, blob.size)) return blob;
  let src = null, url = '';
  try {
    try { src = await createImageBitmap(blob); } catch {
      url = URL.createObjectURL(blob); const img = new Image(); img.src = url; await img.decode(); src = img;
    }
    const sw = src.naturalWidth || src.width, sh = src.naturalHeight || src.height;
    const { w, h: hh } = fitSize(sw, sh);
    const c = document.createElement('canvas'); c.width = w; c.height = hh;
    c.getContext('2d').drawImage(src, 0, 0, w, hh);
    return (await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.9))) || blob;
  } catch { return blob; } finally { src?.close?.(); if (url) URL.revokeObjectURL(url); }
}
const uploadClaudeImage = async (blob) => uploadImage(await toClaudeImage(blob));

// 上傳／拖入的檔案路徑一次貼進去：claude 會把圖片檔路徑認成 [Image #N]，必須包成 bracketed paste，逐字輸入不會被辨識
const pastePaths = (tab, paths) => feed(tab, `\x1b[200~${paths.join(' ')} \x1b[201~`);

export async function pasteImages(tab, blobs) {
  if (!tab || !tab.alive) return toast('沒有作用中的對話', { err: true });
  if (!imagePasteOk(tabTui(tab))) return toast('這個 agent 不支援貼上圖片', { err: true }); // TuiProfile：貼圖片檔路徑不會被當成圖片
  const paths = [];
  for (const b of blobs) {
    const r = await uploadClaudeImage(b);
    if (r.ok) paths.push(r.path); else toast(uploadFailText(b, r.error), { err: true, ms: 6000 });
  }
  if (!paths.length) return;
  pastePaths(tab, paths);
  tab.term.focus();
}

// 手機鍵列「上傳」：系統的檔案選擇器（不設 accept，iOS 才會給「照片圖庫／拍照或錄影／選擇檔案」三個選項；可多選）。
// 選好的檔案上傳成電腦上的副本（圖片照貼上的管線、HEIC 轉 JPEG；其他走 /api/upload-file），路徑以 bracketed paste 貼進選取時的那個分頁。
// 要在使用者手勢（click）裡同步呼叫 picker.click()，瀏覽器才肯開選擇器。input 只建一個、選完清空 value，同一個檔可以再選一次。
// 上傳中再按一次只提示、不開選擇器（大檔要傳好幾分鐘，重選會傳兩份、路徑貼兩次）。
let picker = null, pickerTab = null, uploading = false;
export function openUploadPicker(tab) {
  if (!tab || !tab.alive) return void toast('沒有作用中的對話', { err: true });
  if (uploading) return void toast('上一批檔案還在上傳，傳完會自動貼進去', { ms: 3000 });
  if (!picker) {
    picker = h('input', { type: 'file', multiple: true, hidden: true, on: { change: () => {
      const files = [...picker.files]; picker.value = '';
      if (files.length) uploadPicked(pickerTab, files);
    } } });
    document.body.append(picker);
  }
  pickerTab = tab;
  picker.click();
}
async function uploadPicked(tab, files) {
  uploading = true;
  try { await uploadEach(tab, files); } finally { uploading = false; }
}
async function uploadEach(tab, files) {
  const out = [];
  toast(`正在上傳 ${files.length} 個檔案…`, { ms: 2000 });
  for (const f of files) {
    if (uploadTooBig(f)) { toast(fileUploadFailText(f), { err: true, ms: 6000 }); continue; }
    if (isImageFile(f)) {
      const r = await uploadClaudeImage(f);
      if (r.ok) out.push(r.path); else toast(uploadFailText(f, r.error), { err: true, ms: 6000 });
      continue;
    }
    const r = await uploadFile(f);
    if (r.ok) out.push(quotePath(r.path)); else toast(fileUploadFailText(f, r.error), { err: true, ms: 6000 });
  }
  if (!out.length) return;
  if (!tab?.alive) return void toast('對話已經結束，上傳的檔案沒有貼進去', { err: true });
  pastePaths(tab, out);
  toast(`已上傳 ${out.length} 個檔案並貼進輸入框`, { ms: 2000 });
}

// 拖入：檔案／資料夾 → 貼上路徑（圖片在 App 直接用原檔路徑，claude 會自動附加成 [Image #N]；
// 取不到路徑的圖片才上傳副本）；外部拖入的文字／網址 → 跟 Ctrl+V 一樣當文字貼上
function wireDrop() {
  const box = $('#terms');
  const types = (e) => [...(e.dataTransfer?.types || [])];
  const hasFiles = (e) => types(e).includes('Files');
  // App 內部的拖曳（分頁、側欄排序）一定先觸發本頁的 dragstart；外部拖入不會
  let innerDrag = false;
  document.addEventListener('dragstart', () => { innerDrag = true; });
  document.addEventListener('dragend', () => { innerDrag = false; });
  const accepts = (e) => hasFiles(e) || (!innerDrag && !types(e).includes(TAB_MIME) && types(e).some((t) => t === 'text/plain' || t === 'text/uri-list')); // 別的視窗拖來的分頁不是文字
  // 拖到視窗其他地方放開時，Electron 預設會整頁導向該檔案
  for (const ev of ['dragover', 'drop']) document.addEventListener(ev, (e) => { if (hasFiles(e)) e.preventDefault(); });
  box.addEventListener('dragover', (e) => {
    if (!accepts(e)) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
    box.classList.add('drop'); box.classList.toggle('drop-text', !hasFiles(e));
  });
  box.addEventListener('dragleave', (e) => { if (!box.contains(e.relatedTarget)) box.classList.remove('drop', 'drop-text'); });
  box.addEventListener('drop', (e) => {
    box.classList.remove('drop', 'drop-text');
    if (!accepts(e)) return;
    e.preventDefault();
    const tab = activeTab();
    if (!tab || !tab.alive) return toast('沒有作用中的對話', { err: true });
    if (!hasFiles(e)) {
      // ESC 一律濾掉：避免內容夾帶 ESC[201~ 提早結束 bracketed paste
      const txt = (e.dataTransfer.getData('text/plain') || e.dataTransfer.getData('text/uri-list').split(/\r?\n/).filter((l) => l && !l.startsWith('#')).join(' ')).replace(/\x1b/g, '');
      if (txt) { feed(tab, txt, true); tab.term.focus(); }
      return;
    }
    // webkitGetAsEntry 只在 drop 事件當下有效，先同步分類；items 與 files 順序一致
    const entries = [...e.dataTransfer.items].filter((i) => i.kind === 'file').map((i) => i.webkitGetAsEntry?.());
    const toPath = window.ccNative?.pathForFile;
    const list = [...e.dataTransfer.files].map((f, i) => ({ f, dir: !!entries[i]?.isDirectory, path: toPath ? toPath(f) : '' }));
    dropFiles(tab, list, !!toPath);
  });
}

// 含空白或特殊字元的路徑包雙引號，claude 才會當成一個路徑
const quotePath = (p) => (/[\s"'`$&|;()<>]/.test(p) ? `"${p.replace(/"/g, '\\"')}"` : p);
async function dropFiles(tab, list, native) {
  const out = []; let skipped = 0;
  for (const { f, dir, path } of list) {
    const img = !dir && f.type.startsWith('image/');
    // 需要加引號的圖片路徑不確定 claude 會不會認成圖片、claude 不收的格式（HEIC 等）要轉檔：都改上傳副本（副本路徑不含空白）
    if (path && !(img && (quotePath(path) !== path || needsConvert(f.type)))) { out.push(quotePath(path)); continue; }
    if (img) {
      const r = await uploadClaudeImage(f);
      if (r.ok) out.push(r.path); else toast(uploadFailText(f, r.error), { err: true, ms: 6000 });
      continue;
    }
    skipped++;
  }
  if (skipped) toast(native ? `有 ${skipped} 個項目取不到路徑，已略過` : '瀏覽器模式取不到檔案與資料夾路徑，請改用 App', { err: !out.length });
  if (!out.length || !tab.alive) return;
  pastePaths(tab, out);
  tab.term.focus();
}

export function startConversation(opts) {
  if (!S.pty) {
    api.post('/api/external', opts).then((r) => toast(r.ok ? '已在外部終端開啟' : r.unavailable ? r.error : '開啟失敗', { err: !r.ok, ms: r.unavailable ? 8000 : undefined })); // unavailable：agent 的指令找不到／版本太舊（#81）
    return Promise.resolve(null);
  }
  const ref = ++refSeq;
  const size = currentSize();
  return new Promise((resolve) => {
    pending.set(ref, resolve);
    wsSend({ t: 'start', ref, cols: size.cols, rows: size.rows, ...opts });
  });
}
function currentSize() {
  const t = activeTab();
  if (t) return { cols: t.term.cols, rows: t.term.rows };
  const el = $('#terms'); const px = (S.settings.termFontSize || 13);
  const ui = (S.settings.uiScale || 100) / 100; // #terms 在 body 的 zoom 裡，終端（.pane）抵銷掉了：換成終端的 px 再估
  return { cols: Math.max(60, Math.floor((el.clientWidth * ui - 20) / (px * 0.6))), rows: Math.max(15, Math.floor((el.clientHeight * ui - 12) / (px * 1.2))) };
}

// 開一個乾淨的 Terminal 分頁。cwd 省略＝目前分頁的工作目錄，沒有分頁時用上次開新對話的目錄（伺服器解 'last'，再退回家目錄）；
// 'home'＝家目錄。每次都開新的（不像對話會接回同一個終端）
export function openTerminal(cwd) {
  if (!S.pty) { toast('內建終端（PTY）不可用，無法開 Terminal', { err: true }); return Promise.resolve(null); }
  return startConversation({ kind: 'shell', cwd: cwd || activeTab()?.cwd || 'last' });
}

// 用終端 id 接上伺服器上既有的終端（#135：分頁拖出的新視窗、合併的目標）。只送 attach：終端不在了伺服器回 gone、
// 什麼都不會 spawn——搬家不可能開出新的 agent。分頁在 ws:replay 依 m.term 建立；這個視窗已經有這個分頁就直接用它。
// 回傳分頁，接不上（gone、逾時）回 null，由呼叫端提示
const adopting = new Map(); // 終端 id → resolve
export function adoptTab(id) {
  const had = T.tabs.find((t) => t.id === id);
  if (had) { activate(had.id); return Promise.resolve(had); }
  return new Promise((resolve) => {
    const done = (t) => { if (adopting.get(id) !== done) return; adopting.delete(id); clearTimeout(timer); resolve(t); };
    // 逾時：伺服器那邊可能已經把這一頁當成這個終端的成員（attach 晚到），送 detach 讓它不再算這一頁（#49 的共用尺寸）
    const timer = setTimeout(() => { if (adopting.get(id) === done) wsSend({ t: 'detach', id }); done(null); }, 8000);
    adopting.set(id, done);
    wsSend({ t: 'attach', id });
  });
}
const exitText = (t, code) => (isShell(t) ? `[Terminal 已結束（${code}）]` : exitNotice(S.agents, t.agent, code)); // agent 的全名（#92）

// 同一對話連點兩下不能 resume 兩次（兩個 claude 寫同一個 jsonl 會互相覆蓋）
const opening = new Set();
export async function openConversation(conv) {
  bus.emit('conv-open', conv.id); // 手機版面靠它收起側欄抽屜（mobile.js）；從側欄、對話選單、命令面板開都經過這裡
  const t = tabOf(conv.id);
  if (t) { activate(t.id); bus.emit('conv-opened', { conv, tab: t }); return; } // conv-opened：快取過期提示（CC-72，ui/cachehint.js）
  if (resumeBlocked(conv)) { toast(resumeBlockedText(S.agents, conv), { err: true }); return null; } // gemini 的空 session：--resume 不認（#87）
  if (opening.has(conv.id)) return null;
  opening.add(conv.id);
  try {
    const nt = await startConversation({ sessionId: conv.id });
    if (nt && nt.pane) bus.emit('conv-opened', { conv, tab: nt });
    return nt;
  } finally { opening.delete(conv.id); }
}

export function activate(id) {
  T.active = id;
  for (const t of T.tabs) t.pane.classList.toggle('active', t.id === id);
  const t = activeTab();
  if (t) { t.unread = false; t.quietUntil = Date.now() + REDRAW_MS; requestAnimationFrame(() => { fitTab(t); t.term.focus(); }); }
  bus.emit('tabs'); bus.emit('active');
}
export function closeTab(id) {
  const i = T.tabs.findIndex((t) => t.id === id); if (i < 0) return;
  tabFx.leave(liveTabEl(id)); // 先複製一份播退場（#106）；狀態、active、焦點照舊在 removeTab 立刻換好
  wsSend({ t: 'kill', id });
  removeTab(id);
}
// 分頁拖出去（#67）：只是這個視窗不再顯示，claude 照常在伺服器跑（不送 kill；detach 讓伺服器把這一頁從共用終端的成員拿掉）。
// 主視窗記下拖出去的終端，Ctrl+R、斷線重連的 ws:hello 才不會又接回來；從側欄再開同一個對話時拿掉（ws:started）
function detachTab(id) {
  if (!T.tabs.some((t) => t.id === id)) return;
  wsSend({ t: 'detach', id });
  if (!WIN.extra) setHidden(id, true);
  removeTab(id, { persist: !window.ccWin?.remote }); // 遠端畫面拖出不改那台電腦存的 openTabs（那是那台電腦自己的分頁清單）
}
function removeTab(id, { persist = true } = {}) {
  const i = T.tabs.findIndex((t) => t.id === id); if (i < 0) return;
  const t = T.tabs[i];
  try { t.term.dispose(); } catch { /* */ }
  t.pane.remove(); T.tabs.splice(i, 1);
  if (T.active === id) { const n = T.tabs[Math.min(i, T.tabs.length - 1)]; T.active = null; if (n) activate(n.id); }
  bus.emit('tabs'); bus.emit('active');
  if (persist) persistTabs(); else syncWinTabs();
}
export function cycle(dir) {
  if (!T.tabs.length) return;
  const i = T.tabs.findIndex((t) => t.id === T.active);
  activate(T.tabs[(i + dir + T.tabs.length) % T.tabs.length].id);
}

// 送文字進目前分頁；多行包成 bracketed paste（claude 才會當一整段而不是逐行送出）
// 要送出、而輸入框有草稿時，先送暫存鍵（claude 的 Ctrl+S chat:stash）把草稿暫存起來，否則會跟注入的文字黏在一起送出；
// 送出後（/advisor 這類開選單的指令則是選單關掉後）claude 會自己把草稿放回輸入框（"Draft restored"）。
// 兩次寫入要分開送，同一塊送進去 claude 不一定拆得開。送什麼、隔多久在 tui-map.js 的 injectPlan（查分頁 agent 的 TuiProfile）；
// 直接 wsSend、不經 feed（不進貼上去重、不進 trackDraft）。
export function inject(text, { submit = true, tab = activeTab() } = {}) {
  if (!tab || !tab.alive) { const ok = copyText(text); toast(ok ? '沒有作用中的對話，已複製到剪貼簿' : '沒有作用中的對話'); return false; }
  // draft 還不知道（剛開分頁、Ctrl+R 重連）也當作有
  runPlan(injectPlan(text, tabTui(tab), { submit, draft: tab.draft }), (d) => wsSend({ t: 'in', id: tab.id, d }));
  tab.draft = true; // 送出後 claude 會還原暫存的草稿；只填入不送出則輸入框多了內容
  tab.lastIn = '';
  tab.term.focus();
  return true;
}

// 切分頁／改尺寸／取得焦點會讓 claude 重畫畫面，這段輸出不算「執行中」
const REDRAW_MS = 700;
function fitTab(t) {
  const plan = termPlan(t.share);
  if (plan.mode === 'follow') return followTab(t, plan); // 不是 owner：照 PTY 的尺寸，不 fit、不送 size（#49）
  try { t.fit.fit(); } catch { return; }
  const { cols, rows } = t.term;
  if (t.sentCols === cols && t.sentRows === rows) return;
  t.sentCols = cols; t.sentRows = rows;
  t.quietUntil = Date.now() + REDRAW_MS;
  wsSend({ t: 'size', id: t.id, cols, rows });
}
export function applyTermSettings() {
  const se = S.settings;
  for (const t of T.tabs) {
    Object.assign(t.term.options, { fontFamily: se.termFont, fontSize: se.termFontSize, cursorBlink: se.termCursorBlink, scrollback: se.termScrollback, theme: termTheme() });
    fitTab(t);
  }
}

// Ctrl（Windows）／Cmd（macOS）＋滾輪縮放終端字級：立即套用到所有分頁，停 600ms 才存設定（範圍同設定頁 8–28）。
// capture＋preventDefault：不讓 xterm 捲動、也不讓 Electron／瀏覽器縮放整頁。觸控板的 delta 很碎，累積到一格才換一級。
const FS_MIN = 8, FS_MAX = 28, FS_STEP_PX = 50;
const saveTermFontSize = debounce((v) => saveSettings({ termFontSize: v }), 600);
let zoomAcc = 0;
function wireTermZoom() {
  $('#terms').addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault(); e.stopPropagation();
    zoomAcc += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    if (Math.abs(zoomAcc) < FS_STEP_PX) return;
    const dir = zoomAcc < 0 ? 1 : -1; zoomAcc = 0; // 往上滾＝放大
    const cur = S.settings.termFontSize || 13;
    const next = Math.min(FS_MAX, Math.max(FS_MIN, cur + dir));
    if (next === cur) return;
    S.settings = { ...S.settings, termFontSize: next };
    applyTermSettings();
    saveTermFontSize(next);
  }, { capture: true, passive: false });
}

// 分頁列只能橫向捲：滑鼠滾輪的上下換成左右（觸控板本來就有 deltaX，橫向為主的照原生處理）
function wireTabsWheel() {
  const bar = $('#tabs');
  bar.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    if (bar.scrollWidth <= bar.clientWidth) return;
    e.preventDefault();
    bar.scrollLeft += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * bar.clientWidth : e.deltaY;
  }, { passive: false });
}

// 主視窗：開著的分頁存伺服器（openTabs，重開 App 時可恢復）。分頁拖出來的額外視窗（#67）：只存在這個視窗（sessionStorage），
// 並告訴主行程這個視窗開著哪些終端（主視窗 Ctrl+R 時不接走）；不寫回伺服器
const saveOpenTabs = debounce(() => saveAppState({ openTabs: T.tabs.map((t) => t.sessionId).filter(Boolean) }), 800);
function syncWinTabs() {
  if (!WIN.extra) return saveMainIds(T.tabs.map((t) => t.id)); // 只寫這個視窗的 sessionStorage，不送任何 API
  saveWinTabs(T.tabs.map((t) => ({ id: t.id, sessionId: t.sessionId })));
  reportTerms(T.tabs.map((t) => t.id));
}
function persistTabs() { syncWinTabs(); if (!WIN.extra) saveOpenTabs(); }

// 活動標記：PTY 還在吐字＝思考／執行中（claude 思考時動畫持續輸出）；停 900ms 視為閒置
function markActivity(t) {
  if (!t.busy && Date.now() < (t.quietUntil || 0)) return;
  let changed = false;
  if (!t.busy) { t.busy = true; changed = true; }
  if (t.id !== T.active && !t.unread) { t.unread = true; changed = true; }
  clearTimeout(t.idleT);
  t.idleT = setTimeout(() => { t.busy = false; bus.emit('tabs'); }, 900);
  if (changed) bus.emit('tabs');
}

export function wireTabEvents() {
  wireTermZoom();
  wireTabsWheel();
  bus.on('ws:hello', (m) => {
    S.pty = m.pty;
    const onServer = new Map(m.terms.map((x) => [x.id, x]));
    for (const t of [...T.tabs]) if (!onServer.has(t.id)) removeTab(t.id); // 伺服器重啟過：終端已不存在
    // 多視窗（#67）：額外視窗只接自己的分頁；主視窗照舊全部接上，只跳過拖出去的與其他視窗正開著的（只有一個視窗時兩者都是空的）
    const mine = WIN.extra ? loadWinTabs() : [];
    const scope = { extra: WIN.extra, mine: WIN.extra ? new Set(mine.map((x) => x.id)) : loadMainIds(), hidden: WIN.extra ? new Set() : hiddenIds(), foreign: foreignNow() };
    for (const info of m.terms) {
      const had = T.tabs.find((x) => x.id === info.id);
      if (!had && !showTerm(info, scope)) continue;
      const t = had || createTab(info);
      if (had) t.resync = true; // 同一頁斷線重連：斷線期間送的 size 伺服器沒收到，replay 回來要對一次（見 ws:replay）
      // live（#146）一律明寫：termInfo 沒有這個鍵＝伺服器那邊是 null，寫進 undefined 才會清掉斷線前的舊值
      Object.assign(t, { sessionId: info.sessionId, alive: info.alive, title: info.title, model: info.model, live: info.live });
      wsSend({ t: 'attach', id: info.id });
    }
    const order = WIN.extra ? mine.map((x) => x.id) : S.app.openTabs || [];
    const rank = (t) => { const i = order.indexOf(WIN.extra ? t.id : t.sessionId); return i < 0 ? Infinity : i; };
    T.tabs.sort((a, b) => rank(a) - rank(b));
    if (!T.active && T.tabs.length) activate(T.tabs[T.tabs.length - 1].id);
    bus.emit('tabs'); bus.emit('active');
    syncWinTabs();
    // 斷線重連：還在等的 adoptTab 那次 attach 可能沒送到（它還不在這個視窗的分頁清單裡，上面的迴圈不會補），重送一次
    for (const id of adopting.keys()) wsSend({ t: 'attach', id });
    // 額外視窗剛開：用終端 id 接上拖出來的那個分頁（#135：只 attach，不 start）。拖曳本身就是使用者操作：接手尺寸（claim），
    // 不必等原視窗離開後的寬限期（docs/AI/termshare.md）
    const term = takeTerm();
    if (term) adoptTab(term).then((t) => { if (t) wsSend({ t: 'claim', id: t.id }); else toast('這個分頁的終端已經不在了', { err: true }); });
  });
  bus.on('ws-close', refreshForeign); // 重連時的 ws:hello 用最新的「其他視窗開著的終端」
  bus.on('ws:started', (m) => {
    if (!WIN.extra) setHidden(m.term.id, false); // 主視窗從側欄把拖出去的對話再開回來
    let t = T.tabs.find((x) => x.id === m.term.id);
    if (!t) { t = createTab(m.term); tabFx.enter(t.id); } // 使用者開的才播進場（#106）；ws:hello 接回的不播
    else t.live = m.term.live; // 同一對話接回同一個終端：狀態以伺服器當下為準（#146）
    if (m.size) setShare(t, m.size);
    activate(t.id); persistTabs();
    const r = pending.get(m.ref); if (r) { pending.delete(m.ref); r(t); }
    if (m.term.sessionId && !S.byId.has(m.term.sessionId)) setTimeout(() => loadConvs(), 1500);
  });
  bus.on('ws:replay', (m) => {
    let t = T.tabs.find((x) => x.id === m.id);
    const adopt = adopting.get(m.id);
    if (!t && adopt && m.term) { // adoptTab 等的終端（拖出／合併）：照伺服器的 termInfo 建分頁
      t = createTab(m.term); tabFx.enter(t.id);
      if (!WIN.extra) setHidden(t.id, false); // 主視窗把自己拖出去的分頁合併回來
    }
    if (!t) return;
    t.term.reset();
    if (m.size) setShare(t, m.size); // 先套 PTY 的欄列數再重播，內容才照對的寬度排
    if (m.d) t.term.write(m.d);
    if (m.term) Object.assign(t, { alive: m.term.alive, sessionId: m.term.sessionId, live: m.term.live });
    // 重連後 PTY 的尺寸跟自己以為送過的不一樣（斷線期間改過版面，那筆 size 沒送到）：作廢記錄，下面的 fit 會再送一次
    if (t.resync && m.size && m.size.owner && (m.size.cols !== t.sentCols || m.size.rows !== t.sentRows)) t.sentCols = t.sentRows = null;
    t.resync = false;
    requestAnimationFrame(() => fitTab(t));
    if (adopt) {
      if (!t.alive && m.term && m.term.exitCode != null) t.term.write(`\r\n\x1b[90m${exitText(t, m.term.exitCode)}\x1b[0m\r\n`); // 已結束的分頁搬過來：結束訊息是前端寫的，不在伺服器的緩衝裡
      activate(t.id); persistTabs(); adopt(t);
    }
  });
  bus.on('ws:out', (m) => { const t = T.tabs.find((x) => x.id === m.id); if (t) { t.term.write(m.d); markActivity(t); } });
  // claude 的即時狀態（#145／#146，docs/AI/livestatus.md）：只有 attach 著的終端才收得到；null＝不知道，退回輸出推測
  bus.on('ws:live', (m) => { const t = T.tabs.find((x) => x.id === m.id); if (t) { t.live = m.live; bus.emit('tabs'); } });
  bus.on('ws:exit', (m) => {
    const t = T.tabs.find((x) => x.id === m.id); if (!t) return;
    t.alive = false; t.term.write(`\r\n\x1b[90m${exitText(t, m.code)}\x1b[0m\r\n`);
    bus.emit('tabs');
  });
  bus.on('ws:rebind', (m) => {
    const t = T.tabs.find((x) => x.id === m.id); if (!t) return;
    t.sessionId = m.sessionId; t.title = '';
    // reason 'bind'：還沒有 id 的新對話（codex）第一次綁到自己的存檔，不是換對話，不提示（#83）
    // reason 'clear'：存檔唯讀的 agent（codex）的 /clear 重綁（#84），舊對話不會被歸檔；claude 的 /clear 沒有 reason，文案照舊
    if (m.reason !== 'bind') toast(m.reason === 'continued' ? `${agentLabel(S.agents, t.agent || LEGACY_AGENT)} 把對話接續到新的 session，分頁已跟過去` : m.reason === 'clear' ? '/clear：已切到新對話' : '/clear：已切到新對話，舊對話稍後自動歸檔');
    persistTabs(); setTimeout(() => loadConvs(true), 1200);
    bus.emit('tabs'); bus.emit('active');
  });
  bus.on('ws:tsize', (m) => { const t = T.tabs.find((x) => x.id === m.id); if (t) setShare(t, { cols: m.cols, rows: m.rows, owner: m.owner, shared: m.shared }); });
  bus.on('ws:term-closed', (m) => removeTab(m.id));
  bus.on('ws:gone', (m) => { adopting.get(m.id)?.(null); removeTab(m.id); }); // adoptTab 等的終端已不在：回 null，不開任何東西
  bus.on('ws:term', (m) => {
    const t = T.tabs.find((x) => x.id === m.term.id); if (!t) return;
    const moved = t.sessionId !== m.term.sessionId;
    const gotPid = !t.pid && m.term.pid;
    Object.assign(t, { sessionId: m.term.sessionId, alive: m.term.alive, live: m.term.live, ...(gotPid && { pid: gotPid }) }); bus.emit('tabs');
    if ((moved || gotPid) && t.id === T.active) bus.emit('active'); // 資訊欄的 session ID（#139）跟著換
  });
  // 同一份 spec 已在別的分頁實做（T-010 R5）：不建分頁，交給呼叫端（newconv.js 的 go()）決定停止或轉移
  bus.on('ws:spec-dev-busy', (m) => { const r = pending.get(m.ref); if (r) { pending.delete(m.ref); r({ busy: true, other: m.other }); } });
  bus.on('ws:error', (m) => { toast(m.m, { err: true }); const r = pending.get(m.ref); if (r) { pending.delete(m.ref); r(null); } });
  new ResizeObserver(debounce(() => { const t = activeTab(); if (t) fitTab(t); }, 60)).observe($('#terms'));
  wireDrop();
  wireShareBar();
  wireTabMerge();
}

const TAB_MIME = 'application/x-cc-tab';
let dragTabId = null;
// 拖曳中忽略重繪：活動標記每秒會 emit 'tabs'，換掉被拖的元素會讓 dragend 不觸發
function endTabDrag() {
  if (!dragTabId) return;
  dragTabId = null; renderTabs();
}
document.addEventListener('dragend', endTabDrag);
document.addEventListener('drop', () => setTimeout(endTabDrag));

// ── 拖出分頁列 → 新視窗（#67）。只有桌面 App（preload 的 ccWin）、非觸控、非手機版面；其他情況這幾個監聽一律不動作，分頁列內換順序照舊 ──
// 視窗內：document 接受分頁的 drop，放開的位置不在分頁列就算拖出（分頁自己的 dragover 先處理換順序，已 preventDefault 的不碰）。
// 視窗外：沒有 drop 事件，看 dragend（capture，要早於分頁自己的 dragend 清掉 dragTabId）。判定在 winmode-map.js 的 tabDropOut
const isTabDrag = (e) => !!dragTabId && [...(e.dataTransfer?.types || [])].includes(TAB_MIME) && canTabOut();
document.addEventListener('dragover', (e) => {
  if (e.defaultPrevented || !isTabDrag(e)) return;
  e.preventDefault(); e.dataTransfer.dropEffect = 'move';
});
document.addEventListener('drop', (e) => {
  if (!isTabDrag(e)) return;
  e.preventDefault();
  if (tabDropOut({ kind: 'drop', x: e.clientX, y: e.clientY, bar: $('#tabs').getBoundingClientRect() })) tabOut(dragTabId, { x: e.screenX, y: e.screenY });
});
document.addEventListener('dragend', (e) => {
  if (!dragTabId || !canTabOut()) return;
  const out = tabDropOut({ kind: 'end', x: e.clientX, y: e.clientY, dropEffect: e.dataTransfer?.dropEffect, view: { w: innerWidth, h: innerHeight },
    sx: e.screenX, sy: e.screenY, win: { x: screenX, y: screenY, w: outerWidth, h: outerHeight } });
  if (out) tabOut(dragTabId, { x: e.screenX, y: e.screenY });
}, true);
// 交給主行程開新視窗（本機畫面：新視窗開本機工作台；遠端畫面：新視窗切到同一台電腦），成功後這裡只關分頁、不 kill。
// 新視窗用終端 id attach（#135），不會再起 agent：已結束的、沒有對話 id 的分頁都能拖出
let tabOutBusy = false;
export async function tabOut(id, at) {
  const t = T.tabs.find((x) => x.id === id);
  if (!t || tabOutBusy) return false; // #135：新視窗用終端 id attach，已結束、沒有對話 id、Terminal 分頁都能拖出
  tabOutBusy = true;
  try {
    const r = await requestTabOut(t.id, at);
    if (r.merged) return false; // 已經被別的視窗的分頁列接走（那邊接好後主行程會叫這裡關分頁）
    if (!r.ok) { toast('無法用新視窗開啟這個分頁', { err: true }); return false; }
    detachTab(t.id);
    return true;
  } finally { tabOutBusy = false; }
}
// ── 拖回另一個視窗的分頁列＝合併（#67 的反向）。條件同拖出（canTabOut）；跨視窗的仲裁在主行程（main.js 的 tabMerge）──
// 來源：dragstart 宣告（announceTabDrag），dragend 宣告結束（bubble，晚於上面 capture 的拖出判定，IPC 依序送達）；被接走時（onTabMoved）只關分頁、不 kill，
// 額外視窗因此沒有分頁了就關掉（主視窗不關）。目標：別的視窗在拖同一台工作台的分頁時（onForeignTabDrag），分頁列接受放開、
// 插入點的標記與分頁列內換順序相同（drop-before／drop-after）；放開 → 主行程判給這裡才接上同一個終端（adoptTab＝attach＋claim，#135），接好才通知來源
let announced = false, xdrag = false, xOver = false;
document.addEventListener('dragend', () => { if (announced) { announced = false; announceTabDragEnd(); } });
function xMarks(bar, x) {
  const els = [...bar.querySelectorAll('.tab:not(.leaving)')]; // 退場中的複本不算插入點（#106）
  const i = x === null ? -1 : insertSlot(els.map((el) => { const r = el.getBoundingClientRect(); return { left: r.left, width: r.width }; }), x);
  els.forEach((el, j) => { el.classList.toggle('drop-before', j === i); el.classList.toggle('drop-after', i === els.length && j === els.length - 1); });
  return i < 0 ? null : els[i]?.dataset.id || null;
}
function wireTabMerge() {
  const bar = $('#tabs');
  const leave = () => { if (!xOver) return; xOver = false; xMarks(bar, null); renderTabs(); };
  onForeignTabDrag((on) => { xdrag = on; if (!on) leave(); });
  onTabMoved((id) => {
    if (!T.tabs.some((t) => t.id === id)) return;
    detachTab(id);
    if (WIN.extra && !T.tabs.length) setTimeout(winEmpty, 300); // 拖回去的是最後一個分頁：這個額外視窗沒用了
  });
  const types = (e) => [...(e.dataTransfer?.types || [])];
  bar.addEventListener('dragover', (e) => {
    if (dragTabId || !xdrag || !canTabOut() || types(e).includes('Files')) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move';
    xOver = true; xMarks(bar, e.clientX);
  });
  bar.addEventListener('dragleave', (e) => { if (!bar.contains(e.relatedTarget)) leave(); });
  bar.addEventListener('drop', (e) => {
    if (dragTabId || !(xdrag || xOver) || !canTabOut()) return;
    e.preventDefault();
    const before = xMarks(bar, e.clientX);
    leave();
    mergeIn(before);
  });
}
async function mergeIn(before) {
  const id = await requestTabIn();
  if (!id) return;
  let t = null;
  try { t = await adoptTab(id); } finally { tabInDone(!!t); } // 只 attach（#135）
  if (!t) return toast('無法把分頁合併到這個視窗', { err: true });
  wsSend({ t: 'claim', id: t.id }); // 拖曳就是使用者操作：接手尺寸（同拖出）
  if (before !== t.id) moveTab(t.id, before, false);
  activate(t.id);
}
function moveTab(id, targetId, after) {
  const from = T.tabs.findIndex((t) => t.id === id); if (from < 0 || id === targetId) return;
  const [t] = T.tabs.splice(from, 1);
  const to = T.tabs.findIndex((x) => x.id === targetId);
  T.tabs.splice(to < 0 ? T.tabs.length : to + (after ? 1 : 0), 0, t);
  bus.emit('tabs'); persistTabs();
}
function wireTabDrag(el, t) {
  el.draggable = !document.body.classList.contains('touch'); // 觸控不用原生拖曳：iOS 長按可拖曳的元素會進入系統拖曳，跟長按選單打架（#48）
  const clear = () => el.classList.remove('drop-before', 'drop-after');
  const isAfter = (e) => { const r = el.getBoundingClientRect(); return e.clientX > r.left + r.width / 2; };
  el.addEventListener('dragstart', (e) => { if (document.body.classList.contains('resizing')) { e.preventDefault(); return; } dragTabId = t.id; e.dataTransfer.setData(TAB_MIME, t.id); e.dataTransfer.effectAllowed = 'move'; el.classList.add('dragging');
    if (canTabOut()) { announced = true; announceTabDrag(t.id, t.sessionId); } }); // 讓同一台工作台的其他視窗可以接（合併；#135 起已結束與 Terminal 分頁也行）
  el.addEventListener('dragend', endTabDrag);
  el.addEventListener('dragover', (e) => {
    if (!dragTabId || dragTabId === t.id) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move';
    const a = isAfter(e); el.classList.toggle('drop-after', a); el.classList.toggle('drop-before', !a);
  });
  el.addEventListener('dragleave', clear);
  el.addEventListener('drop', (e) => {
    if (!dragTabId) return;
    e.preventDefault(); const id = dragTabId; dragTabId = null;
    moveTab(id, t.id, isAfter(e)); renderTabs();
  });
}

const baseName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p || '';
export function tabTitle(t) {
  if (isShell(t)) return `Terminal · ${baseName(t.cwd) || '~'}`;
  const c = t.sessionId && S.byId.get(t.sessionId);
  return (c && c.title) || t.title || '新對話';
}
function closeTabs(ids) { for (const id of ids) closeTab(id); }
function tabMenu(t, x, y) {
  const i = T.tabs.findIndex((x2) => x2.id === t.id);
  const ids = (list) => list.map((x2) => x2.id);
  const left = ids(T.tabs.slice(0, i)), right = ids(T.tabs.slice(i + 1));
  menu(x, y, [
    { icon: 'x', label: '關閉', fn: () => closeTab(t.id) },
    { label: '關閉其他分頁', disabled: T.tabs.length < 2, fn: () => closeTabs([...left, ...right]) },
    { label: '關閉右側全部', disabled: !right.length, fn: () => closeTabs(right) },
    { label: '關閉左側全部', disabled: !left.length, fn: () => closeTabs(left) },
    'sep',
    { label: '關閉全部', danger: true, fn: () => closeTabs(ids(T.tabs)) },
  ]);
}
// Terminal 分頁的徽章：一律顯示（跟 agent 徽章同一個樣式，顏色用次要字色）
export function shellBadge() {
  const el = h('span.abadge', { title: 'Terminal', role: 'img', 'aria-label': 'Terminal' }, icon('terminal'));
  el.style.setProperty('--agent-color', 'var(--dim)');
  return el;
}
// 分頁開關的進出場（#106，listfx.js）：只動 opacity／transform，分頁列寬度與 #terms 不動
const tabFx = createListFx({ level: 'base', enterName: 'tab-in', leaveName: 'tab-out' });
const liveTabEl = (id) => $('#tabs').querySelector(`.tab[data-id="${CSS.escape(id)}"]`);
const ST_TITLE = { busy: '執行／思考中', unread: '有新輸出' };
export function renderTabs() {
  if (dragTabId || xOver) return; // 別的視窗的分頁拖在這裡的分頁列上時也不重畫（會洗掉插入位置的標記）
  const bar = $('#tabs');
  bar.replaceChildren(...T.tabs.map((t) => {
    const st = tabState(t); // 有 live 以它為準，否則照舊用 markActivity 的 busy／unread（livestate-map.js）
    const c = t.sessionId && S.byId.get(t.sessionId);
    const color = convColor(c);
    const el = h('div.tab', { class: (t.id === T.active ? 'active ' : '') + (t.alive ? '' : 'dead') + (color ? ' colored' : ''), title: [tabTitle(t), c?.project, c?.handoff?.next && '接續：' + c.handoff.next].filter(Boolean).join('\n') },
      h('span.st', { class: st, title: st === 'waiting' ? waitingTitle(t.live) : ST_TITLE[st] || '' }, st === 'waiting' && icon('pause', 'warn fill')),
      isShell(t) ? shellBadge() : agentBadge(t.agent), // 啟用兩個以上 agent，或這個分頁不是唯一啟用的 agent 才有（#82、#92）
      h('span.tt', tabTitle(t)),
      t.grill && h('button.tq', { title: '有題目等你作答（點開面板）', 'aria-label': '作答', on: { click: (e) => { e.stopPropagation(); bus.emit('grill:open', t.id); } } }, icon('circle-help')),
      h('button.x', { title: keyHint('關閉分頁（Ctrl+Shift+W）'), on: { click: (e) => { e.stopPropagation(); closeTab(t.id); } }, 'aria-label': '關閉分頁' }, icon('x')),
      h('span.rz', { title: '拖拉調整分頁寬度，雙擊還原' }));
    if (color) el.style.setProperty('--tab-color', color);
    el.dataset.id = t.id;
    el.addEventListener('click', () => activate(t.id));
    // 中鍵 mousedown 不擋的話 Chromium 會進自動捲動模式，auxclick 就收不到
    el.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
    el.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); closeTab(t.id); } });
    onContextMenu(el, (x, y) => tabMenu(t, x, y)); // 右鍵；觸控長按（手機沒有右鍵）
    wireTabDrag(el, t);
    tabFx.decorate(el, t.id);
    return el;
  }), h('button.newtab', { title: keyHint('新對話（Ctrl+Shift+N）'), 'aria-label': '新對話', on: { click: () => bus.emit('cmd:new') } }, icon('plus')));
  // 全部關掉時不留複本：沒有真分頁時分頁列的高度由複本撐著（手機版面分頁比新分頁鈕高 1px），移除時 #terms 會多變一次
  if (!T.tabs.length) tabFx.clear();
  else tabFx.restore(bar, { fallback: (node) => bar.insertBefore(node, bar.querySelector('.newtab')) });
  $('#empty').classList.toggle('hide', T.tabs.length > 0);
}
