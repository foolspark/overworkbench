// sidebar.js — 對話樹：最愛 → 各專案（專案內釘選的對話排最上面）→ 已歸檔
import { $, h, ago, toast, copyText, icon, withIcon } from '../util.js';
import { api, bus } from '../api.js';
import { S, loadConvs, saveAppState, plug, convColor, canLifecycle, bgOk } from '../store.js';
import { tabOf, openConversation, activeTab, openTerminal } from '../tabs.js';
import { menu, ask, confirmBox } from './layer.js';
import { lazyCall } from '../lazy.js';
import { openTranscript } from './transcript.js';
import { openNewConversation } from './newconv.js';
import { myBadge, issuesFor, openIssues } from './issues.js';
import { holdToSort, flashDrop } from './dragsort.js';
import { isMobile } from '../mobile.js';
import { onContextMenu } from '../longpress.js';
import { agentBadge } from '../agentbadge.js';
import { resumeBlocked, resumeBlockedText, LEGACY_AGENT } from '../agents-map.js';
import { createListFx } from '../listfx.js';
import { changedIds, planRows } from '../listfx-map.js';
import { cacheState, cacheLabel } from '../cachettl-map.js';
import { sideMetaParts, hasOpenIssue } from '../sidebar-map.js';
import { handoffTip } from '../handoff-map.js';
import { fullNewMenuItem } from './handoff-full.js';
import { tabState, waitingTitle } from '../livestate-map.js';

// 按著滑鼠時先不重繪：整片重建會把按下去的那一列換掉，這次點擊就不會發生。
// 雙擊模式放開後再等一下，第二下才點得到同一列。
let pressAt = 0, releaseAt = 0, pending = false, sorting = false;
const holding = () => sorting || (pressAt && Date.now() - pressAt < 3000) || Date.now() < releaseAt;

const collapsed = () => new Set(S.app.collapsed || []);
async function toggleGroup(key, defaultClosed) {
  const c = collapsed();
  const k = defaultClosed ? '+' + key : key; // 預設收合的群組以 '+' 記「被展開」
  if (c.has(k)) c.delete(k); else c.add(k);
  await saveAppState({ collapsed: [...c] });
}
const PREVIEW = 3;
const expanded = new Set(); // 按過「更多」的專案群組；只記在這次開啟期間
const isClosed = (key, defaultClosed) => (defaultClosed ? !collapsed().has('+' + key) : collapsed().has(key));

// 清單項目的進出場（#106，listfx.js）：只有資料真的新增／移除（含改變狀態，例如歸檔）的那幾列才播。
// 比的是 S.convs 的 `id|state`，不是畫出來的列：收合、「更多」、排序、換位、重送同一份資料都不播。
// 還沒載入過清單（store 的初始空陣列）不當作上一份，否則第一次載入會整份播進場
const rowFx = createListFx({ level: 'base', enterName: 'row-in', leaveName: 'row-out' });
const INITIAL_CONVS = S.convs;
let fxConvs = INITIAL_CONVS, fxKeys = null;
const rowsOf = (box) => [...box.querySelectorAll('.conv[data-fx]:not(.leaving)')].map((el) => ({ key: el.dataset.fx, id: el.dataset.cid, el }));

export function renderSidebar() {
  if (holding()) { pending = true; return; }
  pending = false;
  const root = $('#convlist');
  const keepScroll = root.scrollTop;
  const act = activeTab();
  syncSeen(act);
  // 資料欄位 pinned＝「最愛」（原本的對話釘選），專案內釘選另記在 S.app.pinnedConvs。
  // 最愛只是捷徑：對話照樣留在所屬專案／已歸檔底下，不然從專案找會找不到
  const favs = S.convs.filter((c) => c.pinned);
  const recent = S.convs.filter((c) => c.state === 'recent');
  const archived = S.convs.filter((c) => c.state === 'archived');

  const groups = [];
  if (favs.length) groups.push(group('pinned', withIcon('star', '最愛'), favs, { act, showProject: true }));
  // 釘選的專案依手動順序排最上面，其餘照設定 projectSort；專案內的對話一律依最後對話
  const projects = byProject(recent), pins = pinnedProjects();
  const pinnedP = pins.filter((k) => projects.has(k)).map((k) => [k, projects.get(k)]);
  const restP = sortProjects([...projects].filter(([k]) => !pins.includes(k)));
  for (const [k, cs] of pinnedP) groups.push(group('p:' + k, cs[0].project, cs, { act, cwd: cs[0].projectCwd, limit: true, pkey: k, ppin: true }));
  for (const [k, cs] of restP) groups.push(group('p:' + k, cs[0].project, cs, { act, cwd: cs[0].projectCwd, limit: true, pkey: k }));
  if (archived.length) groups.push(group('archived', withIcon('archive', '已歸檔'), archived, { act, defaultClosed: true, split: true }));
  if (!groups.length) groups.push(h('div.dim', { style: { padding: '16px', textAlign: 'center' } }, '還沒有任何對話'));
  let plan = null;
  if (S.convs !== fxConvs) {
    const keys = S.convs.map((c) => `${c.id}|${c.state}`);
    const ch = changedIds(fxKeys, keys);
    if (ch.added.size || ch.removed.size) {
      const oldRows = rowsOf(root), newRows = rowsOf(h('div', groups));
      plan = planRows({ ...ch, oldRows, newRows });
      for (const k of plan.leave) rowFx.leave(oldRows.find((r) => r.key === k).el);
    }
    fxConvs = S.convs; fxKeys = keys;
  }
  if (plan) for (const k of plan.enter) rowFx.enter(k);
  for (const g of groups) for (const el of g.querySelectorAll('.conv[data-fx]')) rowFx.decorate(el); // 插進畫面前就標好，不多一次 DOM 變動
  root.replaceChildren(...groups);
  rowFx.restore(root);
  root.scrollTop = keepScroll;
}

// 分組鍵用資料夾（同一實體資料夾＝同一專案）；Map 保留清單原本的時間順序
function byProject(convs) {
  const m = new Map();
  for (const c of convs) { const k = c.folder || c.project; if (!m.has(k)) m.set(k, []); m.get(k).push(c); }
  return m;
}
// projectSort：talk＝最後對話（清單本來的順序）／updated＝最後更新（對話檔最後寫入）／name＝名稱
function sortProjects(entries) {
  const mode = S.settings.projectSort || 'talk';
  if (mode === 'name') return entries.sort((a, b) => a[1][0].project.localeCompare(b[1][0].project, 'zh-Hant'));
  if (mode === 'updated') { const top = (cs) => Math.max(...cs.map((c) => c.mtimeMs)); return entries.sort((a, b) => top(b[1]) - top(a[1])); }
  return entries;
}

// 有新回應：Claude 最後一則文字回覆（replyTs）比上次看這筆對話時新 → 側欄藍點，冒出來的當下跳提示。
// 「看過」＝它是目前分頁，記在 localStorage；第一次見到的對話直接當看過。
const SEEN_KEY = 'cc2.seenReply';
const seen = (() => { try { return JSON.parse(localStorage.getItem(SEEN_KEY)) || {}; } catch { return {}; } })();
const lastReply = new Map();
const isUnread = (c) => !!c.replyTs && c.replyTs > (seen[c.id] || '');
function syncSeen(act) {
  let dirty = false;
  for (const c of S.convs) {
    if (!c.replyTs) continue;
    const prev = lastReply.get(c.id); lastReply.set(c.id, c.replyTs);
    const viewing = act && act.sessionId === c.id;
    if (!(c.id in seen) || viewing) { if (seen[c.id] !== c.replyTs) { seen[c.id] = c.replyTs; dirty = true; } continue; }
    if (prev && prev !== c.replyTs && isUnread(c) && c.state === 'recent') toast(`「${c.title}」有新回應`, { ms: 5000 });
  }
  if (dirty) localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
}

// split：已歸檔依專案分小段，找「某專案以前的對話」不用在混雜的清單裡逐筆看專案名
function group(key, title, convs, { act, cwd, defaultClosed = false, showProject = false, split = false, limit = false, pkey = null, ppin = false }) {
  const closed = isClosed(key, defaultClosed);
  const head = h('div.grp-h', { title: ppin ? '長按可上下拖曳調整釘選專案的順序' : null, on: { click: () => toggleGroup(key, defaultClosed) } },
    h('span.tw', icon('chevron-down')), convs.some(isUnread) && h('span.newr', { title: '這裡有 Claude 的新回應還沒看' }),
    h('span.gt', title), h('span.n', `(${convs.length})`),
    cwd && myBadge(issuesFor(cwd), { onClick: (e) => { e.stopPropagation(); openIssues(cwd); } }),
    // 按鈕平常不佔位，滑過才出現；釘選鈕兼當釘選標記、放最右邊，常駐且不會因「＋」出現而移位
    cwd && h('span.gacts',
      plug.on('handoff.triage-btn', 'claude') && h('button.icon.gact', { title: '盤點這個專案的對話、待辦與 git', on: { click: (e) => { e.stopPropagation(); lazyCall('triage', 'openTriage', cwd); } } }, icon('scan-search')), // CC-113
      h('button.icon.gact', { title: '在這個專案開新對話', on: { click: (e) => { e.stopPropagation(); openNewConversation({ cwd }); } } }, icon('plus')),
      pkey && h('button.icon.gact', { class: ppin ? 'pinned' : '', title: ppin ? '取消釘選專案' : '釘選專案（排到最上面）', on: { click: (e) => { e.stopPropagation(); pinProject(pkey); } } }, ppin ? [icon('pin', 'pin-on'), icon('pin-off', 'pin-off')] : icon('pin'))));
  const rows = () => (split ? [...byProject(convs)].map(([k, cs]) => folder(key + ':' + k, cs, { act, defaultClosed }))
    : limit ? limited(key, convs, act) : convs.map((c) => item(c, act, showProject, null, key)));
  const body = h('div.grp-b', closed ? [] : rows());
  const g = h('div.grp', { class: closed ? 'closed' : '' }, head, body);
  if (pkey) onContextMenu(head, (x, y) => { // 右鍵；觸控長按（手機沒有右鍵）
    menu(x, y, [
      cwd && { icon: 'terminal', label: '在這裡開 Terminal', fn: () => openTerminal(cwd) }, // 乾淨的 shell（docs/AI/terminal.md）
      plug.on('handoff.triage-menu', 'claude') && cwd && { icon: 'scan-search', label: '盤點', fn: () => lazyCall('triage', 'openTriage', cwd) }, // T-031：對話／待辦／git 一鍵盤點
      cwd && { icon: 'wrench', label: '修正清單（CodeQL／CodeRabbit）', fn: () => lazyCall('codeql', 'openCodeql', cwd) }, // CC-149
      { icon: ppin ? 'pin-off' : 'pin', label: ppin ? '取消釘選專案' : '釘選專案（排到最上面）', fn: () => pinProject(pkey) },
      ...(convs.some(canLifecycle) ? ['sep', { icon: 'archive', label: `全部歸檔（${convs.filter(canLifecycle).length}）…`, fn: () => archiveAll(convs[0].project, convs) }] : []), // 存檔唯讀的 agent 不算（#86）
    ]);
  });
  // 觸控不啟動長按拖曳排序：手指一移動瀏覽器就接手捲動（pointercancel），本來就拖不動；長按留給上面的選單（#48）
  if (ppin) { g.dataset.ppin = pkey; head.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'touch' && !e.target.closest('button')) dragProject(e, g); }); }
  return g;
}

const pinnedProjects = () => S.app.pinnedProjects || [];
async function pinProject(k) {
  const p = pinnedProjects();
  await saveAppState({ pinnedProjects: p.includes(k) ? p.filter((x) => x !== k) : [...p, k] });
}
// 只在釘選專案之間換位；沒出現在側欄的釘選（例如專案目前只剩歸檔對話）保留在尾端
function dragProject(e, g) {
  const box = $('#convlist'), items = () => [...box.querySelectorAll(':scope > .grp[data-ppin]')];
  holdToSort(e, g, {
    box, items, axis: 'y',
    onStart: () => { sorting = true; },
    onDrop: async () => {
      const order = items().map((x) => x.dataset.ppin);
      const next = [...order, ...pinnedProjects().filter((k) => !order.includes(k))];
      sorting = false;
      if (JSON.stringify(next) !== JSON.stringify(pinnedProjects())) await saveAppState({ pinnedProjects: next });
      else renderSidebar();
      flashDrop(box.querySelector(`:scope > .grp[data-ppin="${CSS.escape(g.dataset.ppin)}"] > .grp-h`));
    },
  });
}
// 專案內釘選的對話依手動順序排最上面、不收進「更多」；其餘超出的部分收在「更多」後面，
// 目前分頁的對話排在後面也照樣顯示，才找得到自己在哪
function limited(key, convs, act) {
  const order = pinnedConvs(), byId = new Map(convs.map((c) => [c.id, c]));
  const pins = order.map((id) => byId.get(id)).filter(Boolean);
  const rest = convs.filter((c) => !order.includes(c.id));
  const pinBox = pins.length ? [h('div.cpins', pins.map((c) => item(c, act, false, 'on', key)))] : [];
  if (rest.length <= PREVIEW + 1) return [...pinBox, ...rest.map((c) => item(c, act, false, 'off', key))];
  const open = expanded.has(key);
  const shown = open ? rest : rest.filter((c, i) => i < PREVIEW || (act && act.sessionId === c.id));
  const toggle = () => { releaseAt = 0; if (open) expanded.delete(key); else expanded.add(key); renderSidebar(); };
  return [...pinBox, ...shown.map((c) => item(c, act, false, 'off', key)),
    h('div.conv-more', { on: { click: toggle } }, open ? withIcon('chevron-up', '收合') : withIcon('chevron-down', `更多（${rest.length - shown.length}）`))];
}

const pinnedConvs = () => S.app.pinnedConvs || [];
export const isConvPinned = (c) => pinnedConvs().includes(c.id);
export async function pinConvInProject(c) {
  const p = pinnedConvs();
  await saveAppState({ pinnedConvs: p.includes(c.id) ? p.filter((x) => x !== c.id) : [...p, c.id] });
}
// 只在同一專案的釘選對話之間換位；其他專案（或已歸檔）的釘選 id 在全域順序裡的位置不動
function dragConv(e, el) {
  const box = $('#convlist'), wrap = el.parentNode, items = () => [...wrap.querySelectorAll(':scope > .conv[data-cpin]')];
  holdToSort(e, el, {
    box, items, axis: 'y',
    onStart: () => { sorting = true; },
    onDrop: async () => {
      const vis = items().map((x) => x.dataset.cpin), all = pinnedConvs();
      const slots = all.map((id, k) => (vis.includes(id) ? k : -1)).filter((k) => k >= 0);
      const next = [...all]; slots.forEach((k, i) => { next[k] = vis[i]; });
      sorting = false;
      if (JSON.stringify(next) !== JSON.stringify(all)) await saveAppState({ pinnedConvs: next });
      else renderSidebar();
      flashDrop(box.querySelector(`.conv[data-cpin="${CSS.escape(el.dataset.cpin)}"]`));
    },
  });
}
// 已歸檔裡的一個專案＝再往內縮一層、可各自收合的目錄（收合狀態與群組共用 S.app.collapsed）
function folder(key, convs, { act, defaultClosed }) {
  const closed = isClosed(key, defaultClosed);
  const head = h('div.sub-h', { on: { click: () => toggleGroup(key, defaultClosed) } },
    h('span.tw', icon('chevron-down')), h('span.gt', convs[0].project), h('span.n', `(${convs.length})`));
  return h('div.sub', { class: closed ? 'closed' : '' }, head, h('div.sub-b', closed ? [] : convs.map((c) => item(c, act, false, null, key))));
}

// 快取估計（T-025）：只對未歸檔的 claude 對話；跟著側欄重畫重算（輪詢至少每 25 秒發一次 convs），不另開計時器
function cacheTag(c) {
  if (c.state !== 'recent') return null;
  const l = cacheLabel(cacheState(c));
  return l && h('span.cache', { class: l.cls, title: l.tip }, l.text);
}

// 第二行：照 sideMetaParts 的結果渲染，只放狀態訊號（CC-92）；下一步文字在整列 title 的 handoffTip 裡
function metaNodes(c, showProject) {
  const tag = cacheTag(c);
  const openIssue = hasOpenIssue(c.handoff?.issueIds, issuesFor(c.projectCwd)?.items);
  return sideMetaParts(c, tag && tag.textContent, { showProject, ago, openIssue }).map((p) => {
    if (p.kind === 'cache') return tag;
    if (p.kind === 'wait') return h('span.ichip.wait', { class: p.cls }, p.text);
    if (p.kind === 'missed') return h('span.missed', { title: '上一輪回覆沒有更新接續' }, p.text);
    return h('span.lead', p.text);
  });
}

// 開著分頁的對話前面的狀態點（#146）：判定與分頁同一個 tabState，但側欄不顯示 unread（閒置與 unread 都是綠點 live，維持原樣）。
// 只有這個前端的分頁才畫點，而這些終端都 attach 著，收得到 live 事件，所以 tab.live 可信（docs/AI/livestatus.md）。
function convDot(tab) {
  const st = tabState(tab);
  if (st === 'waiting') return h('span.dot.waiting', { title: waitingTitle(tab.live) }, icon('pause', 'warn fill'));
  return h('span.dot', { class: st === 'busy' ? 'busy' : st ? 'live' : '' });
}

// pin：'on'＝專案內已釘選、'off'＝可釘選（專案群組裡的列）、null＝不適用（最愛、已歸檔）
// gk：所在群組的鍵（列的唯一鍵＝`gk|id`，最愛與專案裡的同一筆是不同列；#106 的進出場用）
function item(c, act, showProject, pin = null, gk = '') {
  const cpin = pin === 'on';
  const tab = tabOf(c.id);
  // 第二行：時間・快取・誰在等・本輪未更新（CC-92）
  const metaEls = metaNodes(c, showProject);
  const when = c.promptTs ? `你最後發言：${new Date(c.activeAt).toLocaleString()}` : '';
  const color = convColor(c);
  const blocked = !tab && resumeBlocked(c); // 不能接續（gemini 的空 session，#87）：灰掉、滑過說明；開著的分頁照常
  const el = h('div.conv', { class: (act && act.sessionId === c.id ? 'active ' : '') + (c.state !== 'recent' || blocked ? 'dim' : '') + (blocked ? ' noresume' : '') + (color ? ' colored' : '') + (pin ? ' pinnable' : ''), title: [c.title, c.projectCwd, when, handoffTip(c.handoff, new Date()), blocked && resumeBlockedText(S.agents, c)].filter(Boolean).join('\n') },
    tab && convDot(tab),
    h('div.t', isUnread(c) && h('span.newr', { title: 'Claude 有新回應，還沒看' }), agentBadge(c.agent), c.title), // 徽章：啟用兩個以上 agent，或這一列不是唯一啟用的 agent 才有（#82、#92）
    plug.on('knowledge.sidebar-harvest', c.agent || LEGACY_AGENT) && harvestTag(c), // 一列一個對話：看那筆對話的 agent（#80／#86）
    h('div.m', ...metaEls),
    // 與專案標題列同一套：釘選鈕在最右邊、兼當釘選標記常駐，「更多」在它左邊、滑過才出現
    h('span.cacts',
      h('button.icon.more', { title: '更多', 'aria-label': '更多', on: { click: (e) => { e.stopPropagation(); convMenu(c, e.clientX, e.clientY); } } }, icon('ellipsis')),
      pin && h('button.icon.cpin', { class: cpin ? 'pinned' : '', title: cpin ? '取消釘選' : '釘選在專案最上面', on: { click: (e) => { e.stopPropagation(); pinConvInProject(c); } } }, cpin ? [icon('pin', 'pin-on'), icon('pin-off', 'pin-off')] : icon('pin'))));
  if (color) el.style.setProperty('--conv-color', color);
  el.dataset.fx = `${gk}|${c.id}`; el.dataset.cid = c.id;
  const open = () => { releaseAt = 0; return c.state === 'recent' ? openConversation(c) : openTranscript(c); };
  // 手機版面一律點一下就開：觸控上連點兩下不可靠，而且「選取」要看的資訊欄在手機是收起來的
  const dbl = S.settings.openMode === 'double' && !isMobile();
  if (dbl) el.addEventListener('dblclick', open);
  else el.addEventListener('click', open);
  if (dbl) el.addEventListener('click', () => bus.emit('select', c.id));
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); convMenu(c, e.clientX, e.clientY); });
  if (cpin) {
    el.dataset.cpin = c.id;
    el.title += '\n（長按可上下拖曳調整釘選順序）';
    el.addEventListener('pointerdown', (e) => { if (!e.target.closest('button')) dragConv(e, el); });
  }
  return el;
}

// 萃取過知識的對話掛知識庫圖示；之後又長出新內容加紅點（資訊欄的萃取按鈕共用）
export function harvestTag(c) {
  const hv = c.harvested; if (!hv) return null;
  return h('span.hv', { class: hv.fresh ? 'fresh' : '', title: `已萃取知識（${ago(hv.at)}）` + (hv.fresh ? '\n之後有新內容，可再萃取一次' : '') }, icon('library'));
}

// 刪除去哪、怎麼救回來：看伺服器（檔案所在）的平台，不看瀏覽器
export function deleteHint(platform) {
  if (platform === 'darwin') return '會移到 macOS 垃圾桶；後悔時在垃圾桶按「放回原處」（沒有這個選項就把檔案搬回 ~/.claude/projects/ 底下原本的資料夾），就會回到 App。';
  return '會送進 Windows 資源回收筒；後悔時在資源回收筒按「還原」，就會回到 App。';
}

export async function lifecycle(c, op) {
  const verb = { archive: '歸檔', delete: '刪除', restore: '還原' }[op];
  if (op === 'delete' && S.settings.confirmDelete && !(await confirmBox(`刪除「${c.title}」？\n${deleteHint(S.platform)}\n（只是暫時不用、以後可能想看，請改用「歸檔」）`, { ok: '刪除', danger: true }))) return;
  let r = await api.post(`/api/conversations/${c.id}/${op}`);
  if (r.conflict && r.live) {
    if (!(await confirmBox(`「${c.title}」正開在分頁中。要先關閉分頁再${verb}嗎？`, { ok: `關閉並${verb}` }))) return;
    r = await api.post(`/api/conversations/${c.id}/${op}`, { force: true });
  }
  if (!r.ok) return toast(`${verb}失敗：${r.error}`, { err: true });
  toast(`已${verb}：${c.title}` + (r.sidecar === 'failed' ? `（附屬資料夾未${op === 'delete' ? '刪' : '搬'}成功）` : ''));
  loadConvs(true);
}
// 開在分頁中的對話跳過不關：批次動作不該順手殺掉可能正在跑的 claude
async function archiveAll(project, convs) {
  convs = convs.filter(canLifecycle); // 存檔唯讀的 agent（codex）不歸檔，也不算進跳過的筆數（#86）
  const todo = convs.filter((c) => c.state === 'recent' && !tabOf(c.id));
  const skipped = convs.length - todo.length;
  if (!todo.length) return toast('這個專案的對話都開在分頁中，沒有可歸檔的');
  const note = skipped ? `\n開在分頁中的 ${skipped} 筆會跳過。` : '';
  if (!(await confirmBox(`把「${project}」的 ${todo.length} 筆對話全部歸檔？${note}\n歸檔後可在「已歸檔」還原。`, { ok: '全部歸檔' }))) return;
  let ok = 0; const fails = [];
  for (const c of todo) {
    const r = await api.post(`/api/conversations/${c.id}/archive`);
    if (r.ok) ok++; else fails.push(`${c.title}：${r.error}`);
  }
  toast(`已歸檔 ${ok} 筆` + (skipped ? `，跳過 ${skipped} 筆開著的` : '') + (fails.length ? `，${fails.length} 筆失敗\n${fails.join('\n')}` : ''), fails.length ? { err: true } : undefined);
  loadConvs(true);
}
export async function renameConv(c) {
  const t = await ask({ title: '重新命名', input: c.title });
  if (!t || t === c.title) return;
  const r = await api.post(`/api/conversations/${c.id}/rename`, { title: t });
  if (!r.ok) toast(r.error, { err: true }); else loadConvs(true);
}
// 背景 job（#85）：完成時 app.js 的 ws:job 跳「新標題」、清單隨 changed 更新
export async function autoTitle(c) {
  const r = await api.post(`/api/conversations/${c.id}/autotitle`);
  if (!r.ok) toast('命名失敗：' + r.error, { err: true }); else toast('AI 命名中（右上可看進度）…');
}
export async function favConv(c) { await api.post(`/api/conversations/${c.id}/pin`, { pinned: !c.pinned }); loadConvs(); }

// 萃取知識：一律 fork 對話在背景萃取（完整上下文、不注入原對話）；要在對話裡做可用動作「萃取技術知識」
export async function harvest(c) {
  const r = await api.post(`/api/conversations/${c.id}/harvest`, {}, { agent: c.agent || LEGACY_AGENT }); // 報那筆對話的 agent，不是作用中分頁的（#86）
  if (!r.ok) toast(r.error, { err: true }); else toast('已在背景萃取知識（右上可看進度）');
}

export function convMenu(c, x, y) {
  const live = !!tabOf(c.id);
  menu(x, y, [
    c.state === 'recent' && { icon: 'play', label: live ? '切到分頁' : '開啟', fn: () => openConversation(c) },
    { icon: 'eye', label: '檢視全文', fn: () => openTranscript(c) },
    'sep',
    { icon: 'pencil', label: '重新命名', fn: () => renameConv(c) },
    bgOk('title') && { icon: 'wand-sparkles', label: 'AI 命名', fn: () => autoTitle(c) }, // 背景工作沒有 runner 做得到就不出現（#116）
    c.state === 'recent' && { icon: isConvPinned(c) ? 'pin-off' : 'pin', label: isConvPinned(c) ? '取消釘選' : '釘選在專案最上面', fn: () => pinConvInProject(c) },
    { icon: c.pinned ? 'star-off' : 'star', label: c.pinned ? '移出最愛' : '加入最愛', fn: () => favConv(c) },
    fullNewMenuItem(c), // 用詳細接續開新對話（T-026，handoff 插件、claude 對話）
    plug.on('knowledge.sidebar-harvest', c.agent || LEGACY_AGENT) && bgOk('harvest') && { icon: 'library', label: '萃取技術知識', fn: () => harvest(c) },
    // 存檔唯讀的 agent（caps.lifecycle.archive=false，codex）沒有歸檔／還原／刪除（R10，#86）
    ...(canLifecycle(c) ? ['sep',
      c.state === 'recent' && { icon: 'archive', label: '歸檔', fn: () => lifecycle(c, 'archive') },
      c.state !== 'recent' && { icon: 'archive-restore', label: '還原', fn: () => lifecycle(c, 'restore') },
      { icon: 'trash-2', label: '刪除…', danger: true, fn: () => lifecycle(c, 'delete') }] : []),
    'sep',
    { icon: 'folder-open', label: '開啟工作目錄', fn: () => api.post(`/api/conversations/${c.id}/reveal`).then((r) => !r.ok && toast(r.error, { err: true })) },
    { icon: 'copy', label: '複製 Session ID', fn: () => toast(copyText(c.id) ? '已複製' : '複製失敗') },
  ]);
}

export function wireSidebar() {
  $('#convlist').addEventListener('pointerdown', () => { pressAt = Date.now(); });
  const release = () => {
    if (!pressAt) return;
    pressAt = 0; releaseAt = S.settings.openMode === 'double' ? Date.now() + 500 : 0;
    setTimeout(() => { if (pending && !holding()) renderSidebar(); }, Math.max(0, releaseAt - Date.now()) + 20); // click 在 pointerup 之後才派發，延到它之後
  };
  window.addEventListener('pointerup', release, true);
  window.addEventListener('pointercancel', release, true);
}
