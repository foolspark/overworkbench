// palette.js — Ctrl+K 萬用面板：一個輸入框找「對話／內文／動作／知識／指令」。前綴：@ 對話、? 內文、/ 動作、# 知識、> 指令。
import { h, matchAll, toast, icon, withIcon, keyHint, isModEnter } from '../util.js';
import { api, bus } from '../api.js';
import { S, plug, togglePin, savePins, tabTui, actionsReady } from '../store.js';
import { openLayer } from './layer.js';
import { openConversation, inject, feed, activeTab, openTerminal, isShell } from '../tabs.js';
import { openTranscript } from './transcript.js';
import { lazyCall } from '../lazy.js';
const openDoc = (it) => lazyCall('knowledge', 'openDoc', it); // 知識庫面板用到才載（T-013）
import { actionText, resumeHandoff } from './issues.js';
import { holdToSort, flashDrop } from './dragsort.js';
import { isMobile } from '../mobile.js';
import { resolveAction, actionsFor, shellActions } from '../tui-map.js';

const SCOPES = [['all', '全部'], ['conv', '@ 對話'], ['text', '? 內文'], ['action', '/ 動作'], ['kb', '# 知識'], ['cmd', '> 指令']];
const PREFIX = { '@': 'conv', '?': 'text', '/': 'action', '#': 'kb', '>': 'cmd' };
const openConv = (c) => (c.state === 'recent' ? openConversation(c) : openTranscript(c));
const convSub = (c) => `${c.project}${c.state === 'archived' ? '・已歸檔' : ''}`;
let kbCache = { at: 0, items: [] };
let commands = [];
export function setCommands(list) { commands = list; }

// 動作的顯示名稱一律帶圖示（內建各自有，值為 SVG 圖示名稱；Skills 用 puzzle、使用者自訂用 zap），讓動作列與資訊欄同功能的按鈕一眼對得上
export const actionIcon = (a) => a.icon || (a.skill ? 'puzzle' : 'zap');
export const actionLabel = (a) => withIcon(actionIcon(a), a.name);
// 分組＋種類：只填入不送出的標「填入」、按鍵型動作（#66）標「按鍵」
export const actionSub = (a) => `${a.group}${a.key ? '・按鍵' : a.submit === false ? '・填入' : ''}`;

// 動作依哪個 agent 的 TuiProfile 解析（T-002 #77）：目前分頁的；沒有作用中分頁時用 /api/actions 回的預設 agent 那份
export const tuiOf = tabTui; // 規則見 store.js 的 tabTui（#90：tab.tui 整個不存在才退回）
// 目前分頁看得到的動作（canonical 動作補上 text；這個 agent 不支援的濾掉）：動作列、命令面板、「更多」都吃這份
// S.actions 還不是目前分頁 agent 的（切到新 agent、/api/actions 還沒回來）＝空，回來後經 bus 'actions' 重畫（#84）
// Terminal 分頁只列 App 型動作（shellActions：文字動作會被打進 shell）
export const visibleActions = () => (!actionsReady() ? [] : isShell(activeTab()) ? shellActions(S.actions.list) : actionsFor(S.actions.list, tuiOf(activeTab())));

export function runAction(a) {
  // App 型動作（core/actions.js 的 app 欄位）：不需要作用中的對話，也不送任何東西進 PTY
  if (a.app === 'terminal') { openTerminal(); bus.emit('action-run'); return; }
  const t = activeTab();
  if (!t) { toast('先開一個對話再執行動作'); return; }
  if (isShell(t)) { toast('Terminal 分頁不能執行送進對話的動作'); return; } // 釘選或命令面板的舊清單：文字不能打進 shell
  const r = resolveAction(a, tuiOf(t)); // canonical → 這個 agent 的位元組／指令文字（T-002 #77）
  if (!r) { toast('這個對話的 agent 不支援這個動作'); return; }
  a = { ...a, ...r }; // 之後的 key＝要送的序列、text＝要送的文字
  // 按鍵型動作（#66，b-mode 的 Shift+Tab）：序列直接進 PTY——inject 會先送 \x13 暫存草稿、還會補 Enter。
  // 觸控裝置不 focus（會叫出螢幕鍵盤）；keep：模式常要連按，動作列不收
  if (a.key) { feed(t, a.key); if (!document.body.classList.contains('touch')) t.term.focus(); bus.emit('action-run', { keep: true }); return; }
  // 依接續繼續（CC-77）：上下文太大或下一步是另一件工作時，確認框預設開新對話
  if (a.fill === 'handoff-step') { resumeHandoff(undefined, a.text, { submit: a.submit !== false }); bus.emit('action-run'); return; }
  inject(actionText(a), { submit: a.submit !== false }); bus.emit('action-run'); // 手機上展開的動作列執行後收起（softkeys.js，#56）
}

// lock：鎖定在單一類別（例：動作列的「全部動作」只列動作，不混入對話／知識），不顯示類別切換、前綴與 Tab 失效
export async function openPalette(scope = 'all', initial = '', { lock = false } = {}) {
  // 手機版面從動作列「更多」開的（#58）：底部面板、有標題列（關閉鈕）、沒有搜尋列，也不 focus 輸入框——觸控上會叫出螢幕鍵盤。
  // input 照樣建立（collect 讀它的值，恆為空）；開的當下判斷一次，開著時拉寬視窗不切換
  const sheet = lock && scope === 'action' && isMobile();
  const focusSearch = () => { if (!sheet) input.focus(); };
  const input = h('input', { type: 'text', placeholder: lock && scope === 'action' ? '搜尋動作…' : '搜尋對話、內文（?）、動作、知識、指令…', spellcheck: false, value: initial });
  const scopeBtns = lock ? [] : SCOPES.map(([k, t]) => h('button.chip', { dataset: { k }, on: { click: () => { scope = k; focusSearch(); draw(); } } }, t));
  const res = h('div.res');
  // 全文搜尋會整檔讀所有 jsonl：只在「內文」類別才打
  const ft = { q: '', hits: [], err: '', loading: false, timer: 0 };
  function fullText(q) {
    if (q === ft.q) return;
    clearTimeout(ft.timer);
    Object.assign(ft, { q, hits: [], err: '', loading: q.length >= 2 });
    if (!ft.loading) return;
    ft.timer = setTimeout(async () => {
      const r = await api.get('/api/search?q=' + encodeURIComponent(q)).catch((e) => ({ ok: false, error: String(e.message || e) }));
      if (ft.q !== q) return;
      Object.assign(ft, { loading: false, hits: r.ok ? r.hits : [], err: r.ok ? '' : r.error || '未知錯誤' });
      draw();
    }, 250);
  }
  const L = openLayer({ cls: 'palette', sheet, title: sheet ? '全部動作' : '', onClose: () => { clearTimeout(ft.timer); ft.q = null; } });
  if (!sheet) L.el.querySelector('.box-h').remove();
  L.body.replaceWith(h('div', !sheet && h('div.pin', h('span.dim', icon('search')), input, h('button.icon.m-only', { title: '關閉', 'aria-label': '關閉', on: { click: () => L.close() } }, icon('x')), h('div.scopes', scopeBtns)), res,
    h('div.foot', h('span', '↑↓ 選擇'), h('span', 'Enter 執行'), h('span', keyHint('Ctrl+Enter 釘到動作列')), !lock && h('span', 'Tab 切換類別'), h('span', 'Esc 關閉'))));
  let rows = [], sel = 0, note = '';

  const kbOn = plug.on('knowledge.kb-search'); // 「知識庫」插件沒啟用：不抓、不列知識
  if (kbOn && Date.now() - kbCache.at > 60000) api.get('/api/knowledge').then((r) => { if (r.ok) { kbCache = { at: Date.now(), items: r.items }; draw(); } });

  function collect() {
    let q = input.value; let sc = scope;
    if (PREFIX[q[0]]) { if (!lock) sc = PREFIX[q[0]]; q = q.slice(1); }
    const lim = sc === 'all' ? 7 : 60;
    const out = []; note = '';
    const add = (sec, items, hint) => { if (items.length) out.push({ sec, items: items.slice(0, lim), hint }); };
    if (sc === 'all' || sc === 'action') {
      const pins = S.actions.pins;
      const cmd = (a) => { const m = /^\/\S+/.exec(a.text || ''); return m && h('span.cmd', ` (${m[0]})`); };
      const row = (a) => ({ main: [actionLabel(a), cmd(a)], sub: actionSub(a), run: () => runAction(a), pin: { id: a.id, on: pins.includes(a.id) } });
      const pinned = (a) => ({ ...row(a), drag: a.id });
      const hit = visibleActions().filter((a) => matchAll(`${a.name} ${a.text || ''} ${a.group} ${a.desc}`, q));
      if (lock) {
        const byId = new Map(hit.map((a) => [a.id, a]));
        const mine = pins.map((id) => byId.get(id)).filter(Boolean);
        add(withIcon('pin', '動作列'), mine.map(pinned), mine.length > 1 && '拖曳把手或長按調整順序');
        add('其他動作', hit.filter((a) => !pins.includes(a.id)).map(row));
      } else add('動作', [...hit.filter((a) => a.app), ...hit.filter((a) => !a.app)].map(row)); // App 型動作（開 Terminal）排最前：「全部」只列 7 筆，不然會被截掉看不到
    }
    if (sc === 'all' || sc === 'conv') {
      add('對話', S.convs.filter((c) => matchAll([c.title, c.project, c.preview, c.handoff?.next, c.handoff?.todo, c.handoff?.done].join(' '), q))
        .map((c) => ({ main: c.title, sub: convSub(c), run: () => openConv(c) })));
    }
    const t = q.trim();
    if (sc === 'text') {
      fullText(t);
      if (t.length < 2) note = '輸入至少 2 個字搜尋對話內文';
      else if (ft.loading) note = '搜尋對話內文中…';
      else if (ft.err) note = `內文搜尋失敗：${ft.err}（改字即重試）`;
      else add('內文', ft.hits.map((x) => [x, S.byId.get(x.id)]).filter(([, c]) => c)
        .map(([x, c]) => ({ main: c.title, sub: `${x.count} 處・${convSub(c)}`, snip: x.snippet, run: () => openConv(c) })));
    }
    if (kbOn && (sc === 'all' || sc === 'kb')) {
      add('知識', kbCache.items.filter((k) => matchAll(`${k.title} ${k.keywords.join(' ')} ${k.summary}`, q))
        .map((k) => ({ main: k.title, sub: { tech: '技術筆記', note: '筆記', memory: '專案記憶', skill: 'Skill', legacy: '舊報告' }[k.kind], run: () => openDoc(k) })));
    }
    if (sc === 'all' || sc === 'cmd') add('指令', commands.filter((c) => (!c.when || c.when()) && matchAll(c.name + ' ' + (c.keys || ''), q)).map((c) => ({ main: c.name, sub: c.keys || '', run: c.run })));
    if (sc === 'all' && t.length >= 2) add('內文', [{ main: withIcon('search', `搜尋對話內文「${t}」`), sub: '? 前綴或 Tab 切到內文', stay: true, run: () => { scope = 'text'; draw(); focusSearch(); } }]);
    return out;
  }
  function draw() {
    for (const b of scopeBtns) b.classList.toggle('on', b.dataset.k === scope);
    const secs = collect(); rows = [];
    const nodes = [];
    for (const s of secs) {
      nodes.push(h('div.sec', s.sec, s.hint && h('span.sec-hint', s.hint)));
      for (const it of s.items) {
        const i = rows.length; rows.push(it);
        nodes.push(h('div.it', { class: it.snip ? 'two' : null, title: it.snip, dataset: it.drag ? { i, pid: it.drag } : { i }, onpointerdown: it.drag ? (e) => sortPinned(e, e.currentTarget) : null, on: { mousemove: () => { if (sel !== i && !res.classList.contains('sorting')) { sel = i; mark(); } }, click: () => exec(i) } },
          it.drag && h('span.grip', { title: '拖曳調整動作列順序', onpointerdown: (e) => { e.stopPropagation(); sortPinned(e, e.currentTarget.closest('.it'), true); } }, icon('grip-vertical')),
          h('span.main', it.main), h('span.sub', it.sub),
          it.snip && h('span.snip', it.snip),
          it.pin && h('button.pt', { class: it.pin.on ? 'on' : '', title: keyHint(it.pin.on ? '從動作列移除（Ctrl+Enter）' : '釘到動作列（Ctrl+Enter）'), 'aria-label': it.pin.on ? '從動作列移除' : '釘到動作列', on: { click: (e) => { e.stopPropagation(); pin(i); } } }, icon('pin', it.pin.on ? 'fill accent' : ''))));
      }
    }
    if (!rows.length) nodes.push(h('div.dim', { style: { padding: '14px' } }, note || '沒有符合的結果'));
    res.replaceChildren(...nodes); sel = Math.min(sel, Math.max(0, rows.length - 1)); mark();
  }
  // 「動作列」區段：長按拖曳上下換位，放開寫回 pins（有搜尋篩選時，只重排看得到的那幾項所佔的位置）
  // now：按在把手上，立即拿起；按在列的其他地方要長按
  function sortPinned(e, el, now = false) {
    if (!now && e.target.closest('button')) return;
    const pinned = () => [...res.querySelectorAll('.it[data-pid]')];
    holdToSort(e, el, {
      box: res, items: pinned, axis: 'y', now,
      onStart: () => { sel = Number(el.dataset.i); mark(); },
      onDrop: async () => {
        const vis = pinned().map((x) => x.dataset.pid);
        const all = S.actions.pins, slots = all.map((id, k) => (vis.includes(id) ? k : -1)).filter((k) => k >= 0);
        const next = [...all]; slots.forEach((k, n) => { next[k] = vis[n]; });
        const moved = JSON.stringify(next) !== JSON.stringify(all);
        if (moved) await savePins(next);
        draw(); focusSearch();
        if (moved) flashDrop(res.querySelector(`.it[data-pid="${CSS.escape(el.dataset.pid)}"]`));
      },
    });
  }
  function mark() { for (const el of res.querySelectorAll('.it')) el.classList.toggle('sel', Number(el.dataset.i) === sel); res.querySelector('.it.sel')?.scrollIntoView({ block: 'nearest' }); }
  function exec(i) { const it = rows[i]; if (!it) return; if (!it.stay) L.close(); it.run(); }
  async function pin(i) { const it = rows[i]; if (!it?.pin) return; await togglePin(it.pin.id); draw(); focusSearch(); }
  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(rows.length - 1, sel + 1); mark(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); mark(); }
    else if (isModEnter(e)) { e.preventDefault(); pin(sel); }
    else if (e.key === 'Enter') { e.preventDefault(); exec(sel); }
    else if (e.key === 'Tab') { e.preventDefault(); if (lock) return; const i = SCOPES.findIndex(([k]) => k === scope); scope = SCOPES[(i + (e.shiftKey ? -1 : 1) + SCOPES.length) % SCOPES.length][0]; draw(); }
  });
  draw(); setTimeout(focusSearch, 0);
}
