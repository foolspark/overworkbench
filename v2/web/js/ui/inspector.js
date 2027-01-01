// inspector.js — 右側「脈絡」：把對話、接續、相關知識、生命週期串在一起
import { $, h, toast, debounce, icon, withIcon, copyText, ago } from '../util.js';
import { api, bus } from '../api.js';
import { S, dirKey, plug, saveLayout, canLifecycle, CONV_COLORS, convColor, tabTui, agentCan, bgOk } from '../store.js';
import { activeTab, inject, tabTitle, isShell, shellBadge } from '../tabs.js';
import { lifecycle, renameConv, harvest, favConv, harvestTag } from './sidebar.js';
import { openTranscript } from './transcript.js';
import { lazyCall } from '../lazy.js';
const openDoc = (it) => lazyCall('knowledge', 'openDoc', it); // 知識庫面板用到才載（T-013）
import { menu, confirmBox, ask } from './layer.js';
import { closeMobileInspector, isMobile } from '../mobile.js';
import { onContextMenu } from '../longpress.js';
import { renderHandoff, renderDirIssues, issuesFor } from './issues.js';
import { quotaCard, lastQuota } from './quota.js';
import { statusCard, syncTick } from './statuscard.js';
import { statusSummary } from '../status-map.js';
import { cacheState } from '../cachettl-map.js';
import { tuiCommand } from '../tui-map.js';
import { agentBadge } from '../agentbadge.js';
import { liveNameView, LIVE_NAME_COPIED } from '../livename-map.js';
import { idSectionOf, shellPidView, PID_COPIED } from '../shellpid-map.js';
import { setPanel } from '../panelfx.js';
import { setSelected, ensure } from './worktasks.js';
import { triageBlock, specsBlock, taskActions, taskWorkspace } from './tasktab.js';
import { TABS, DEFAULT_TAB, resolveTab, tabOfBlock, emptyText } from '../inspector-tabs-map.js';

// 分頁沒有對話記錄：一般是還沒寫出存檔；存檔會被 agent 自己刪掉的（gemini 的空 session，caps.store.mayVanish）結束後就是被刪了（#87）
const noRecordText = (t) => (!t.alive && t.sessionId && agentCan('store.mayVanish', t.agent) ? '（沒有對話內容：結束時已被 agent 自己刪除）' : '（新對話，尚未寫入）');

let relatedFor = '', relatedItems = [], usage = null, usageFor = '', git = null, gitFor = '', branch = null, branchFor = '', notes = [], notesFor = '', notesViewer = false;
// 最近一次抓用量失敗（伺服器回錯或逾時）：只給空狀態挑字用，不影響要不要抓（T-040 R4／R5）
let apiError = false;

// 脈絡三分頁（T-040 R3）：選中的頁籤與各頁捲動位置只存在記憶體（D14），重繪、換對話都保留，重開回預設頁
let inspTab = DEFAULT_TAB;
const inspScroll = { status: 0, task: 0, doc: 0 };
// 右欄看得到而且停在任務頁（T-041）：唯讀，給 worktasks 的可見判準用；wireInspector 之前一律 false
let inspShown = () => false;
export const taskVisible = () => inspTab === 'task' && inspShown();
// 作用中分頁的 agent（Terminal 分頁與沒有分頁回空字串）：合併卡、快取走秒、#usage 摘要共用
const tabAgentOf = (t) => (t && !isShell(t) ? t.agent || currentConv()?.agent || 'claude' : '');
// 合併卡的快取走秒（T-041 AC6.3）：只由 wireInspector 註冊的頁籤切換、右欄開合、visibilitychange、換分頁呼叫；renderInspector 不碰
const tick = () => syncTick({ visible: inspShown(), tab: inspTab, agent: tabAgentOf(activeTab()) });

export function currentConv() {
  const t = activeTab();
  return t && t.sessionId ? S.byId.get(t.sessionId) || null : null;
}

// 手機版面資訊欄是全螢幕圖層：標題列＋關閉鈕（.m-only，桌面寬度不顯示）；每次重繪都要帶上
const mobileHead = () => h('div.insp-head.m-only', h('div.bt', withIcon('info', '脈絡')), h('button.icon', { title: '關閉', 'aria-label': '關閉', on: { click: closeMobileInspector } }, icon('x')));

// 頁籤列（不標數量，D15）：切換只換顯示中的面板，不重繪、不重抓（R5）；左右方向鍵在頁籤間移動
function tabBar(panels) {
  const bar = h('div.insp-tabs', { role: 'tablist', 'aria-label': '脈絡', on: { keydown: (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const i = TABS.findIndex((x) => x.key === inspTab), n = TABS.length;
    const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : n - 1)) % n].key;
    selectTab(next, bar, panels); bar.querySelector(`[data-tab="${next}"]`)?.focus(); e.preventDefault();
  } } });
  for (const { key, label } of TABS) bar.append(h('button.insp-tab', { type: 'button', role: 'tab', id: `insp-tab-${key}`, 'aria-controls': `insp-panel-${key}`, 'aria-selected': String(key === inspTab), tabindex: key === inspTab ? '0' : '-1', dataset: { tab: key }, on: { click: () => selectTab(key, bar, panels) } }, label));
  return bar;
}
function selectTab(key, bar, panels) {
  key = resolveTab(key);
  if (key === inspTab) return;
  inspScroll[inspTab] = panels[inspTab].scrollTop;
  inspTab = key;
  for (const b of bar.children) { const on = b.dataset.tab === inspTab; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; }
  for (const [k, p] of Object.entries(panels)) p.hidden = k !== inspTab;
  panels[inspTab].scrollTop = inspScroll[inspTab];
  // 切到任務頁不重繪：只叫資料層補抓（冪等），資料到了由 wireInspector 的 worktasks 監聽重畫（T-041 GAP-7）
  if (inspTab === 'task') ensure(taskDir());
  bus.emit('insp-tab', inspTab); // 快取走秒跟著頁籤開關（wireInspector 監聽）
}
// 任務頁的工作區（R2 選法）：有分頁時以作用中對話的目錄當 activeCwd，沒有分頁時看選中目錄與最近對話
const taskDir = () => { const t = activeTab(), c = currentConv(); return taskWorkspace(t ? (c && c.projectCwd) || t.cwd : ''); };

// 任務頁入口（T-041 R5）：待辦與盤點的入口共用。有傳 dir 就存成選中目錄；桌面展開右欄（同 toggleLayout 的做法）、手機開 m-insp；最後切到任務頁並重畫
export function openTaskTab(dir) {
  if (dir) setSelected(dir);
  if (isMobile()) { document.body.classList.remove('m-side'); document.body.classList.add('m-insp'); }
  else {
    saveLayout({ insp: true });
    setPanel($('#inspector'), document.body, 'no-insp', true, { onLayout: () => requestAnimationFrame(() => window.dispatchEvent(new Event('resize'))) });
  }
  inspTab = 'task';
  renderInspector();
}

export function renderInspector() {
  const box = $('#inspector');
  const t = activeTab(), c = currentConv();
  const blocks = [], put = (name, node) => { if (node) blocks.push([name, node]); };
  // 用量額度是帳號層級，沒開對話也顯示；額度卡是同一個節點，搬進狀態頁（D10）
  const qc = quotaCard();
  let hint = null;
  const ws = taskDir();
  if (!t) { hint = h('div.dim', '開啟一個對話後，這裡會顯示它的接續報告、相關知識與操作。'); put('quota', qc); noTabBlocks(ws, put); }
  else inspBlocks(t, c, qc, put, ws);
  // 三個面板依區塊歸屬（tabOfBlock）分好；沒有區塊的頁放空狀態（emptyText），不整頁空白（R4）
  const ctx = { conv: !!t, kind: !t ? '' : isShell(t) ? 'terminal' : t.agent || c?.agent || 'claude', blocks: blocks.map(([name]) => name), apiError: !!t && apiError && usageFor === t.sessionId, workspace: ws || '' };
  const panels = {};
  for (const { key } of TABS) panels[key] = h('div.insp.insp-panel', { role: 'tabpanel', id: `insp-panel-${key}`, 'aria-labelledby': `insp-tab-${key}`, dataset: { tab: key }, hidden: key !== inspTab });
  if (hint) panels[DEFAULT_TAB].appendChild(hint);
  for (const [name, node] of blocks) panels[tabOfBlock(name)].appendChild(node);
  for (const { key } of TABS) { const e = emptyText(key, ctx); if (e && !panels[key].childNodes.length) panels[key].appendChild(h('div.dim.insp-empty', e)); }
  // 重繪前記下目前面板的捲動位置（右欄收起時量不到，不覆蓋）；重繪後寫回
  const prev = box.querySelector('.insp-panel:not([hidden])');
  if (prev && prev.clientHeight) inspScroll[inspTab] = prev.scrollTop;
  box.replaceChildren(mobileHead(), tabBar(panels), ...TABS.map(({ key }) => panels[key]));
  panels[inspTab].scrollTop = inspScroll[inspTab];
}

// 有分頁時的各區塊，依原本順序交給 put(區塊名, 節點)；各區塊的插件閘控照舊
function inspBlocks(t, c, qc, put, ws) {
  // 合併狀態卡排在狀態頁最上面（T-041 R6）：上下文、快取倒數（推估）、額度摘要；額度詳細仍是下面的 qc
  if (!isShell(t)) put('statuscard', statusCard({ agent: tabAgentOf(t), usage: usageFor === t.sessionId ? usage : null, conv: c }));
  put('identity', h('div', h('div.title', { title: '點一下重新命名', on: { click: () => c && renameConv(c) } }, isShell(t) ? shellBadge() : agentBadge(t.agent || c?.agent), tabTitle(t)), // 徽章：啟用兩個以上 agent，或這個分頁不是唯一啟用的 agent 才有（#82、#92）
    dirLine(c ? c.projectCwd || '' : t.cwd || ''),
    branchLine((c && c.projectCwd) || t.cwd),
    plug.on('tabcolor.color-swatches') && colorSwatches(t, c)));

  // 身分分類（shellpid-map.js 的 idSectionOf）：agent 分頁＝SESSION（#147：模型 → session 名稱 → session ID；設定 sessionInfo 可關）；
  // Terminal 分頁＝PID（不受 sessionInfo 控制，沒在跑就不畫）
  const which = idSectionOf(t, S.settings);
  const sess = which === 'pid' ? pidSection(t) : which === 'session' ? sessionSection(t, c) : null;
  if (sess) put(which, sess);

  if (usage && usageFor === t.sessionId && usage.tokens == null) put('context', h('div', h('h3', 'CONTEXT'), h('div.kv', '已壓縮，下一句更新')));
  else if (usage && usageFor === t.sessionId) {
    const compactCmd = tuiCommand(tabTui(t), 'compact'); // 分頁 agent 沒有 compact（TuiProfile）就不給按鈕（T-002 AC3.3）
    const pct = Math.min(100, Math.round((usage.tokens / usage.contextWindow) * 100));
    put('context', h('div', h('h3', `CONTEXT ${pct}%`), h('div.kv', `${(usage.tokens / 1000).toFixed(1)}k / ${fmtWin(usage.contextWindow)} tokens`),
      h('div.bar', { class: pct >= 85 ? 'bad' : pct >= 65 ? 'warn' : '' }, h('i', { style: { width: pct + '%' } })),
      pct >= 65 && t.alive && compactCmd && h('div.btns', { style: { marginTop: '6px' } }, h('button', { on: { click: () => inject(compactCmd) } }, withIcon('shrink', '壓縮對話')))));
  }

  put('quota', qc);

  // 接續與目錄待辦屬於「接續與待辦」插件（claude 專屬，#86）：原本看資料有沒有、不看插件開關，這裡只多看 agent（claude 分頁照舊）
  const hoOk = plug.fits('handoff.handoff-card');
  const ho = hoOk && c?.handoff;
  const hasHo = ho && (ho.next || ho.todo || ho.done);
  if (hasHo) put('handoff', renderHandoff(ho, c, S.actions.list.find((a) => a.id === 'b-resume-handoff')?.text));

  // 目錄待辦取任務頁的工作區（沒有選中目錄時＝作用中對話的目錄；新對話還沒寫入時用分頁的 cwd）；完整清單鈕統一放在 taskActions
  const iss = hoOk && issuesFor(ws);
  if (iss) put('dirIssues', renderDirIssues(iss, c, { more: false }));
  // 插件開著只是還沒有資料：任務頁寫明「還沒有」，不落到「插件已關閉」那句（GAP，見 S7 decisions）
  if (hoOk && !isShell(t) && !hasHo && !iss && !(apiError && usageFor === t.sessionId)) put('handoff', h('div.dim.insp-empty', '這個對話還沒有接續報告，這個目錄也沒有待辦'));
  workBlocks(ws, put);

  if (plug.on('notes.notes') && !isShell(t)) put('notes', renderNotes(t, c)); // Terminal 沒有對話記錄可比對

  if (plug.on('knowledge.related') && !isShell(t)) put('related', h('div', h('h3', withIcon('library', '相關知識')),
    relatedItems.length ? relatedItems.map((it) => h('div.kbrow',
      h('span.kt', { title: it.summary || it.title, on: { click: () => openDoc(it) } }, it.title),
      t.alive && h('button', { title: '把這篇筆記的路徑送進對話，請 Claude 參考', on: { click: () => inject(`請參考這份筆記：${it.file}`, { submit: false }) } }, '引用')))
      : h('div.dim', { style: { fontSize: '12px' } }, c ? '沒有比對到相關的技術筆記' : '對話寫入後才會比對')));

  const gb = plug.on('devflow.git-buttons') && bgOk('reorganize') ? gitButtons((c && c.projectCwd) || t.cwd) : [];
  const life = c && canLifecycle(c); // 存檔唯讀的 agent（codex）沒有歸檔／刪除（R10，#86）
  if (c || gb.length) {
    put('actions', h('div', h('h3', '操作'), h('div.btns',
      gb,
      c && plug.on('knowledge.harvest') && bgOk('harvest') && h('button', { title: c.harvested ? (c.harvested.fresh ? '萃取過，之後有新內容' : '萃取過，之後沒有新內容') : '', on: { click: () => harvest(c) } }, c.harvested ? [withIcon('library', '再萃取一次'), c.harvested.fresh && h('i.hvdot')] : withIcon('library', '萃取知識')),
      c && h('button', { on: { click: () => openTranscript(c) } }, withIcon('eye', '全文')),
      c && h('button', { on: { click: () => favConv(c) } }, c.pinned ? withIcon('star-off', '移出最愛') : withIcon('star', '加入最愛')),
      c?.state === 'recent' && life && h('button', { on: { click: () => lifecycle(c, 'archive') } }, withIcon('archive', '歸檔')),
      c && life && h('button.danger', { on: { click: () => lifecycle(c, 'delete') } }, withIcon('trash-2', '刪除')))));
  }
  if (plug.on('devflow.reorg')) put('reorg', reorgSummary((c && c.projectCwd) || t.cwd));
}

// 任務頁接在接續卡與目錄待辦後面的區塊（T-041 R3）：盤點建議、進行中 spec、三顆按鈕；資料只讀 worktasks 快取，閘控在 tasktab／worktasks
function workBlocks(ws, put) {
  put('triage', triageBlock(ws));
  put('specs', specsBlock(ws));
  put('taskActions', taskActions(ws));
}

// 沒有分頁（T-041 R4／D17）：任務頁照工作區選法畫精簡版；沒有作用中對話，所以沒有接續卡
function noTabBlocks(ws, put) {
  const iss = plug.fits('handoff.handoff-card') && issuesFor(ws);
  if (iss) put('dirIssues', renderDirIssues(iss, null, { more: false }));
  workBlocks(ws, put);
}

// 所在分支（跟 git 狀態同一套更新時機）；不是 git repo 就不顯示
// 專案路徑：在這台電腦上點一下用檔案管理員開資料夾；手機版面或遠端裝置（branch.local 不是 true）改成複製路徑——開的會是主機上的 Finder
function dirLine(dir) {
  const b = branch && branchFor === dirKey(dir || '') ? branch : null;
  if (!dir) return h('div.kv', dir);
  if (!b?.local || isMobile()) return h('div.kv.link', { title: '點一下複製路徑', on: { click: () => {
    const ok = copyText(dir); toast(ok ? '已複製路徑' : '複製失敗', { err: !ok });
  } } }, dir);
  return h('div.kv.link', { title: '開啟資料夾', on: { click: async () => {
    const r = await api.post('/api/reveal-dir', { dir });
    if (!r.ok) toast(r.error || '開不起資料夾', { err: true });
  } } }, dir);
}

// SESSION 分類：模型、session 名稱（claude 專屬）、session ID 依序排列；都沒有就整段不畫。
// originator：codex 存檔是誰寫的（CLI／桌面版／VS Code，#83）
function sessionSection(t, c) {
  const model = [c?.model || t.model, c ? `${c.state === 'recent' ? '' : '・' + c.state}` : noRecordText(t), c?.originator ? `・來源 ${c.originator}` : ''].filter(Boolean).join(' ');
  const rows = [model && h('div.kv', model), liveNameLine(t), sessionLine(t)].filter(Boolean);
  return rows.length ? h('div', h('h3', 'SESSION'), ...rows) : null;
}

// PID（Terminal 分頁）：shell 的 PTY pid，點一下複製（拿去 kill、看 ps）；沒在跑就整段不畫。複製的做法同 sessionLine
function pidSection(t) {
  const v = shellPidView(t);
  if (!v) return null;
  const { pid } = v;
  const copy = () => {
    const fallback = () => { const ok = copyText(pid); toast(ok ? PID_COPIED : '複製失敗：請手動選取', { err: !ok }); };
    if (!(window.isSecureContext && navigator.clipboard?.writeText)) return fallback();
    navigator.clipboard.writeText(pid).then(() => toast(PID_COPIED), fallback);
  };
  return h('div', h('h3', 'PID'), h('div.kv.sid.link', { title: v.title, on: { click: copy } }, h('span', pid)));
}

// session ID（#139）：點一下複製，拿去給別的 agent／session 找這個對話。看分頁的 sessionId（/clear、接續、codex 綁定後 ws:rebind 會換掉並重繪）；
// Terminal 分頁與還沒綁定的新分頁沒有 id，不顯示。複製照 termtext.js：先在點按手勢內走 clipboard API（iOS Safari 的 copyText 可能選不到），失敗才退回 copyText
function sessionLine(t) {
  const id = !isShell(t) && t.sessionId;
  if (!id) return null;
  const copy = () => {
    const fallback = () => { const ok = copyText(id); toast(ok ? '已複製 session ID' : '複製失敗：請手動選取', { err: !ok }); };
    if (!(window.isSecureContext && navigator.clipboard?.writeText)) return fallback();
    navigator.clipboard.writeText(id).then(() => toast('已複製 session ID'), fallback);
  };
  return h('div.kv.sid.link', { title: `session ID：${id}\n點一下複製`, on: { click: copy } }, h('span', id));
}

// session 名稱（#147）：claude 自己的名稱（/rename 後是自訂名），不同 agent 交接時貼名稱溝通；點一下複製。
// 名稱隨分頁的 live（termInfo 與 ws:live，#145）而來；沒在跑或沒有 live 不顯示。複製的做法同 sessionLine
function liveNameLine(t) {
  const v = liveNameView(t);
  if (!v) return null;
  const { name } = v;
  const copy = () => {
    const fallback = () => { const ok = copyText(name); toast(ok ? LIVE_NAME_COPIED : '複製失敗：請手動選取', { err: !ok }); };
    if (!(window.isSecureContext && navigator.clipboard?.writeText)) return fallback();
    navigator.clipboard.writeText(name).then(() => toast(LIVE_NAME_COPIED), fallback);
  };
  return h('div.kv.sid.link', { title: v.title, on: { click: copy } }, h('span', name));
}

// 所在分支：有遠端網頁（branch.web）時點一下開分支頁。本機由伺服器開系統瀏覽器（Electron 的 window.open 會開成 App 子視窗）；
// 遠端裝置在自己的瀏覽器開，而且要在點擊當下同步開（await 之後才開，iOS 會擋成彈出視窗）
function branchLine(dir) {
  const b = branch && branchFor === dirKey(dir || '') ? branch : null;
  if (!b?.branch) return null;
  const label = h('span', b.detached ? `${b.branch}（detached）` : b.branch);
  const base = b.detached ? '不在分支上（detached HEAD 或 rebase 進行中）' : '目前所在的分支';
  if (!b.web) return h('div.kv.branch', { title: base }, icon('git-branch'), label);
  return h('div.kv.branch.link', { title: `${base}\n點一下開啟 ${b.web}`, on: { click: async () => {
    if (!b.local) return void window.open(b.web, '_blank', 'noopener');
    const r = await api.post('/api/branch/open', { dir });
    if (!r.ok) toast(r.error || '開不起瀏覽器', { err: true });
  } } }, icon('git-branch'), label);
}

// 分頁顏色是 App 的功能（R12，#85）：點色塊＝寫工作台的 convmeta.json（所有 agent），分頁、側欄與這裡的標示隨清單更新。
// agent 的 TuiProfile 有 color 指令（claude 的 /color）時照舊把它送進終端讓終端一致（位元組不變），這時要終端活著才顯示；
// 其他 agent 只寫 convmeta，要有對話記錄（綁定前的新分頁沒有 key 可寫）才顯示。記錄還沒寫出來的 claude 新對話只送 /color，之後沿用 jsonl 的顏色
function colorSwatches(t, c) {
  const cmd = tuiCommand(tabTui(t), 'color');
  if (cmd ? !t.alive : !c) return null;
  const cur = convColor(c) ? c.color : null;
  const set = (name) => {
    if (cmd) { if (activeTab() !== t) return; inject(`${cmd} ${name}`); } // inject 只送作用中分頁：保險，這個資訊欄若不是作用中分頁的就兩邊都不做（不送錯對象、convmeta 也不與終端分歧）
    if (c) api.post(`/api/conversations/${c.id}/color`, { color: name }).then((r) => { if (!r.ok) toast(r.error || '顏色沒有存起來', { err: true }); });
  };
  const sw = (name, rgb) => {
    const b = h('button.sw', { class: cur === name ? 'on' : '', title: cmd ? `${cmd} ${name}` : `顏色 ${name}`, 'aria-label': `顏色 ${name}`, on: { click: () => cur !== name && set(name) } });
    b.style.setProperty('--sw', rgb);
    return b;
  };
  return h('div.swatches', Object.entries(CONV_COLORS).map(([n, rgb]) => sw(n, rgb)),
    h('button.sw.none', { class: cur ? '' : 'on', title: cmd ? `${cmd} default（不標示顏色）` : '不標示顏色', 'aria-label': '不標示顏色', on: { click: () => cur && set('default') } }, icon('x')));
}

// 整理未 push：交給背景獨立 agent 跑 commit-reorganize，不注入對話；App 不 push。
// 只整理不在任何遠端分支上的 commit（unpublished），已發布的絕不改寫。
function gitButtons(dir) {
  const g = git && gitFor === dirKey(dir) ? git : null;
  if (!g || !g.unpublished || !bgOk('reorganize')) return []; // 背景工作沒有 runner 做得到（claude 關閉）就不出現（#116、AC10.7）
  const list = g.commits.map((x) => `・${x.hash} ${x.subject}`).join('\n') + (g.unpublished > g.commits.length ? `\n…另有 ${g.unpublished - g.commits.length} 筆` : '');
  const organize = async () => {
    if (!(await confirmBox(`${g.branch} 有 ${g.unpublished} 筆還沒發布到任何遠端：\n${list}\n\n會在背景開獨立的 agent 用 commit-reorganize 依主題重新整理這 ${g.unpublished} 筆（已在遠端的不動、不注入這個對話）。整理完內容必須與現在完全相同才會套用，工作目錄與沒 commit 的修改不受影響。不會 push。`, { title: '整理未 push 的 commit', ok: '開始整理' }))) return;
    const r = await api.post('/api/git/reorganize', { dir });
    if (r.ok) toast('已在背景整理（右上可看進度）'); else toast(r.error || '無法開始整理', { err: true });
  };
  return [h('button', { title: `背景整理還沒發布的 ${g.unpublished} 筆 commit（不會 push）`, on: { click: organize } }, withIcon('brush-cleaning', `整理未 push（${g.unpublished}）`))];
}
const reorgDone = new Map();
bus.on('git-reorganized', (r) => { reorgDone.set(dirKey(r.dir), r); refresh(); });
function reorgSummary(dir) {
  const r = dir && reorgDone.get(dirKey(dir));
  if (!r) return null;
  const rows = (xs) => xs.map((x) => h('div.kv', `${x.hash} ${x.subject}`));
  return h('div', h('h3', withIcon('brush-cleaning', '整理結果')),
    h('div.kv', r.changed ? `${r.before.length} 筆 → ${r.after.length} 筆。${r.summary || ''}` : `沒有變動。${r.summary || ''}`),
    r.changed && h('details', h('summary.dim', '前後對照'), h('div.dim', '整理前'), rows(r.before), h('div.dim', '整理後'), rows(r.after),
      h('div.dim', { title: '內容相同，還原只會把分支指回舊的 commit' }, `還原：${r.restore}`)),
    h('div.btns', h('button', { on: { click: () => { reorgDone.delete(dirKey(r.dir)); renderInspector(); } } }, '知道了')));
}

const isStandalone = () => navigator.standalone === true || !!window.matchMedia?.('(display-mode: standalone)').matches;

// 相關筆記清單由伺服器從對話 jsonl 推出；移除／改名記在 state
async function loadNotes(id) {
  const r = await api.get(`/api/conversations/${id}/notes`);
  notes = r.ok ? r.items : []; notesFor = id; notesViewer = !!(r.ok && r.viewer);
}
// 類型圖示：其餘（png／jpg／gif／webp／svg）都是圖片
const NOTE_ICON = { html: 'globe', md: 'file-text', pdf: 'file' };
const NOTES_RECENT = 5;
function renderNotes(t, c) {
  // 「相關知識」已列出的筆記不重複出現
  const norm = (p) => String(p || '').replace(/\//g, '\\').toLowerCase();
  const shown = new Set(relatedItems.map((x) => norm(x.file)));
  const list = c && notesFor === t.sessionId ? notes.filter((x) => !shown.has(norm(x.path))) : [];
  const call = async (op, it, body = {}) => {
    const r = await api.post(`/api/conversations/${c.id}/notes/${op}`, { path: it.path, ...body });
    if (!r.ok) toast(r.error || '操作失敗', { err: true });
    return r;
  };
  const reload = async () => { await loadNotes(c.id); renderInspector(); };
  const rename = async (it) => {
    const stem = it.name.replace(/\.[^.]+$/, '');
    const name = await ask({ title: '重新命名', message: `改的是實際檔名；同目錄同名的 .md 與 .html 會一起改。\n${it.path}`, input: stem, ok: '改名' });
    if (name == null || !name.trim() || name.trim() === stem) return;
    const r = await call('rename', it, { name: name.trim() });
    if (r.ok) { toast(`已改名：${r.files.map((f) => f.split(/[\\/]/).pop()).join('、')}`); reload(); }
  };
  // 遠端裝置（或電腦不是 Windows）開檢視頁（#71）：在點擊當下同步 window.open（iOS 在 await 之後開會被當成彈出視窗擋掉）。
  // App 裡由主行程接手交給系統瀏覽器（electron/remote-nav.js）
  const open = (it) => {
    if (!notesViewer || !it.view) return call('open', it);
    if (!it.exists) return toast('找不到檔案（可能已刪除或移動）', { err: true });
    // iPhone 主畫面的網頁 App（standalone）沒有網址列與上一頁：在原地開外殼頁，頂列有「返回工作台」（#72）
    if (isStandalone()) return void location.assign(it.view + '?shell=1');
    window.open(it.view, '_blank', 'noopener');
  };
  // 檢視頁的完整網址：拿去別的瀏覽器開（主畫面網頁 App 沒有網址列）。簽章網址不需要裝置 cookie，有效到伺服器重啟。
  // 分享要在點擊當下同步呼叫（iOS 需要使用者手勢）；使用者按取消會 reject AbortError，不算錯
  const viewUrl = (it) => new URL(it.view, location.href).href;
  const share = (it) => {
    navigator.share({ title: it.name, url: viewUrl(it) }).catch((e) => { if (e && e.name !== 'AbortError') toast('無法分享，改用「複製連結」', { err: true }); });
  };
  const copyLink = (it) => { const ok = copyText(viewUrl(it)); toast(ok ? '已複製連結（工作台重啟後失效）' : '複製失敗', { err: !ok }); };
  // 走背景 job，不注入對話
  const visualize = async (it) => { if ((await call('visualize', it)).ok) toast('已在背景製作 html（右上可看進度）'); };
  const ctx = (x, y, it) => {
    const linkable = it.view && it.exists;
    menu(x, y, [
      notesViewer ? { icon: 'globe', label: '用瀏覽器開啟', fn: () => open(it) } : { icon: 'folder-open', label: '從檔案總管開啟', fn: () => call('reveal', it) },
      linkable && typeof navigator.share === 'function' && { icon: 'share', label: '分享…', fn: () => share(it) },
      linkable && { icon: 'link', label: '複製連結', fn: () => copyLink(it) },
      { icon: 'pencil', label: '重新命名', fn: () => rename(it) },
      it.ext === 'md' && bgOk('visualize') && { icon: 'sparkles', label: '視覺化 html', fn: () => visualize(it) },
      'sep',
      { label: '移除（只從清單拿掉，不動檔案）', fn: async () => { if ((await call('hide', it)).ok) reload(); } },
    ]);
  };
  const noteRow = (it) => {
    const when = it.last ? new Date(it.last).toLocaleString() : '';
    const tip = [it.path, when && `最後碰到：${when}`, !it.exists && '（找不到檔案）'].filter(Boolean).join('\n');
    const row = h('div.kbrow.note', { class: it.exists ? '' : 'gone', title: tip },
      h('span.kt', { on: { click: () => open(it) } }, [icon(NOTE_ICON[it.ext] || 'image'), ' ' + it.name]),
      it.last ? h('span.nt', ago(it.last)) : null);
    onContextMenu(row, (x, y) => ctx(x, y, it)); // 右鍵；觸控長按（手機沒有右鍵）
    return row;
  };
  // 由新到舊（最後一次被 Read／Write／Edit 的時間）：新產出的檔案在最上面
  const byLast = (a, b) => (b.last || 0) - (a.last || 0);
  const live = list.filter((x) => x.exists).sort(byLast);
  const recent = live.slice(0, NOTES_RECENT), older = live.slice(NOTES_RECENT);
  // 收合狀態只記在這台裝置（localStorage），資訊欄重畫時沿用
  return h('div', fold('notes', withIcon('notebook-pen', '相關筆記'), live.length ? [
    recent.map(noteRow),
    older.length > 0 && fold('notesOlder', `更早的（${older.length}）`, older.map(noteRow), false, 'sub'),
  ] : h('div.dim', { style: { fontSize: '12px' } }, c ? '這個對話還沒讀過或產出 .md／.html／圖片' : '對話寫入後才會列出')));
}

// 可收合的區塊：<details>＋標題前的箭頭；開合記在 localStorage cc2.fold（per key）
function fold(key, title, body, dflt = true, cls = '') {
  let open = dflt;
  try { const v = JSON.parse(localStorage.getItem('cc2.fold') || '{}')[key]; if (typeof v === 'boolean') open = v; } catch { /* 讀不到就用預設 */ }
  const d = h('details.fold', { class: cls, open }, h('summary', cls ? h('span.fh', icon('chevron-right', 'fcaret'), title) : h('h3', icon('chevron-right', 'fcaret'), title)), body);
  d.addEventListener('toggle', () => {
    try { const m = JSON.parse(localStorage.getItem('cc2.fold') || '{}'); m[key] = d.open; localStorage.setItem('cc2.fold', JSON.stringify(m)); } catch { /* 存不了就只在這次有效 */ }
  });
  return d;
}

// 清單每幾秒就會變一次（任何一筆對話寫入都算）：用量與筆記只在「目前這筆」長大時重抓，
// git 狀態只在換對話、定時輪詢、手動重新整理時查（每次要起好幾個 git 行程）。
let force = false, fetchedKey = '';
const refresh = (f = true) => { if (f) force = true; refreshSoon(); };
const refreshSoon = debounce(async () => {
  const forced = force; force = false;
  const t = activeTab(); const c = currentConv();
  if (t && t.sessionId && c) {
    const key = `${t.sessionId}:${c.size}:${c.mtimeMs}`;
    if (forced || key !== fetchedKey) {
      fetchedKey = key;
      const u = await api.get(`/api/conversations/${t.sessionId}/usage`);
      if (u.ok) { usage = u; apiError = false; } else { usage = null; apiError = true; }
      usageFor = t.sessionId; updateUsageChip(u);
      if (plug.on('notes.notes')) await loadNotes(t.sessionId);
    }
    const text = [c.title, c.handoff?.next, c.handoff?.todo, c.handoff?.done].filter(Boolean).join(' ');
    if (!plug.on('knowledge.related')) { relatedItems = []; relatedFor = ''; }
    else if (text !== relatedFor) {
      relatedFor = text;
      const r = await api.get('/api/knowledge/related?text=' + encodeURIComponent(text));
      relatedItems = r.items || [];
    }
  } else { usage = null; relatedItems = []; relatedFor = ''; notes = []; notesFor = ''; fetchedKey = ''; updateUsageChip(null); }
  const dir = (c && c.projectCwd) || t?.cwd;
  if (!dir) { branch = null; branchFor = ''; }
  else if (forced || branchFor !== dirKey(dir)) { const b = await api.get('/api/branch?dir=' + encodeURIComponent(dir)); branch = b.ok ? b : null; branchFor = dirKey(dir); }
  if (!dir || !plug.on('devflow.git-buttons')) { git = null; gitFor = ''; }
  else if (forced || gitFor !== dirKey(dir)) { const g = await api.get('/api/git/status?dir=' + encodeURIComponent(dir)); git = g.ok ? g : null; gitFor = dirKey(dir); }
  renderInspector();
}, 300);

const fmtWin = (n) => (n >= 1000000 ? +(n / 1000000).toFixed(1) + 'M' : (n / 1000).toFixed(0) + 'k');

function updateUsageChip(u) {
  // T-041 R7：文字與 title 都由 status-map 摘要產生；文字（—／已壓縮／N%）和 b813bea 逐字相同（壓縮後沒有用量時不顯示舊值，CC-76），
  // title 是合成摘要（上下文、claude 快取剩餘分鐘、和作用中分頁同 agent 的已載入額度最後一筆）；不發請求
  const el = $('#usage');
  const t = activeTab(), c = currentConv(), agent = tabAgentOf(t);
  const s = statusSummary({ agent, usage: u, cache: cacheState(c), quota: lastQuota(agent) });
  const pct = u && u.ok && u.tokens != null ? Math.round((u.tokens / u.contextWindow) * 100) : null;
  el.replaceChildren(withIcon('brain', s.chip)); el.className = 'chip' + (pct >= 85 ? ' bad' : pct >= 65 ? ' warn' : '');
  el.title = s.title;
}

export function wireInspector() {
  bus.on('active', () => { refresh(); tick(); });
  bus.on('insp-tab', tick); // 切頁籤：快取走秒只在狀態頁跑（T-041 AC6.3）
  bus.on('convs', () => refresh(false));
  bus.on('worktasks', () => renderInspector()); // 任務頁資料寫進快取後重畫一次（只註冊一次；這時已是 fresh，不再發 GET）
  // 定時重抓（外面改了 git 狀態、分支）只在資訊欄看得到時做；收起或視窗切走時不抓，重新看得到就補抓一次。context 用量徽章不受影響：對話一有新內容就經 convs 更新
  const inspVisible = () => document.visibilityState === 'visible' && (isMobile() ? document.body.classList.contains('m-insp') : !document.body.classList.contains('no-insp'));
  inspShown = inspVisible; // taskVisible() 共用同一個可見判定（T-041）
  let shown = inspVisible();
  const onShow = () => { const v = inspVisible(); if (v && !shown && activeTab()) refresh(); shown = v; tick(); }; // 右欄開合、前景／背景：快取走秒跟著開關
  document.addEventListener('visibilitychange', onShow);
  new MutationObserver(onShow).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  setInterval(() => { if (activeTab() && inspVisible()) refresh(); }, 15000);
  // 點徽章不直接壓縮（誤點代價高），給選單
  $('#usage').addEventListener('click', (e) => {
    const t = activeTab();
    if (!t) return toast('沒有作用中的對話');
    const r = e.currentTarget.getBoundingClientRect();
    const compact = tuiCommand(tabTui(t), 'compact'), context = tuiCommand(tabTui(t), 'context'); // 分頁 agent 沒有的指令（TuiProfile）不列（T-002 AC3.3）
    menu(r.left, r.bottom + 4, [
      compact && { icon: 'shrink', label: `壓縮對話（${compact}）`, fn: () => inject(compact) },
      context && { icon: 'chart-column', label: `內容組成（${context}）`, fn: () => inject(context) },
      { icon: 'refresh-cw', label: '重新整理用量', fn: refresh },
    ]);
  });
}
