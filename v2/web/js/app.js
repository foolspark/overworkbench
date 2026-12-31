// app.js — 啟動與接線
import { renderHome } from './ui/home.js';
import { setVisibleProbe, markConvsLoaded } from './ui/worktasks.js';
import { $, h, toast, ago, icon, withIcon, keyHint, IS_MAC } from './util.js';
import { api, bus, connect } from './api.js';
import { S, FALLBACK_MODELS, loadConvs, loadSettings, loadActions, preloadActions, setTabAgent, featureOn, agentPrefs, tabTui, loadModels, loadAgentModels, loadIssues, loadRegistry, plug, layoutState, saveLayout, loadUpdate, setUpdate, updateNotify, updateUnseen, updateId, shouldToastUpdate, markUpdateToasted } from './store.js';
import { T, wireTabEvents, renderTabs, activeTab, activate, closeTab, cycle, inject, applyTermSettings, openConversation, startConversation, isShell } from './tabs.js';
import { wireKeys } from './keys.js';
import { wireResizers } from './resize.js';
import { isMobile, toggleDrawer, toggleMobileInspector, wireMobile } from './mobile.js';
import { wireSoftKeys } from './softkeys.js';
import { setPanel, panelShown } from './panelfx.js';
import { wireScrollBottom } from './termscroll.js';
import { wireIconAnim } from './icon-anim.js';
import { renderSidebar, wireSidebar } from './ui/sidebar.js';
import { renderInspector, wireInspector, currentConv, taskVisible, openTaskTab } from './ui/inspector.js';
import { liveNameView } from './livename-map.js';
import { wireQuota } from './ui/quota.js';
import { renderActionbar, syncActionbarAgent } from './ui/actionbar.js';
import { openPalette, setCommands } from './ui/palette.js';
import { openNewConversation } from './ui/newconv.js';
import { panels, lazyCall } from './lazy.js';
import { runsToLoad } from './lazy-map.js';
import { closeAllLayers, menu } from './ui/layer.js';
import { track } from './track.js';
import { PLUGIN_COMMANDS } from './action-registry-map.js';
import { reqItems, reqVisible, reqStatus } from './req-map.js';
import { wireGrill } from './ui/grill.js';
import { wirePeers, peerMoreItem } from './ui/peers.js';
import { wireCacheHint } from './ui/cachehint.js';
import { wireHandoffFull } from './ui/handoff-full.js';
import { applyCurrentTheme } from './theme.js';
import { tuiCommand } from './tui-map.js';
import { modelMenu, modelMenuOn, agentModelMenu } from './modelsel-map.js';
import { WIN, refreshForeign } from './winmode.js';
import { badgesKey } from './agentbadge.js';
import { noAgentEnabled, NO_AGENT_TEXT } from './agents-map.js';

// 延後載入的面板（T-013，名單在 lazy-map.js）：名稱與原本 import 的一樣，用到才載入那個模組
const openKnowledge = (...a) => lazyCall('knowledge', 'openKnowledge', ...a);
const openSettings = (...a) => lazyCall('settings', 'openSettings', ...a);
const openFeedback = (...a) => lazyCall('feedback', 'openFeedback', ...a);
const openVibe = (...a) => lazyCall('vibe', 'openVibe', ...a);
const openSpec = (...a) => lazyCall('spec', 'openSpec', ...a);
const loadSpecRuns = () => lazyCall('spec', 'loadSpecRuns'); // 載入 spec.js 時它的頂層開始收 ws:spec；這裡再重抓一次最新狀態
const openGrillRuns = (...a) => lazyCall('grillrun', 'openGrillRuns', ...a);
const loadGrillRuns = () => lazyCall('grillrun', 'loadGrillRuns'); // 同上：ws:grill-run
// 插件頁開著時插件工作的結果畫在頁內、不另外 toast；設定模組還沒載入＝插件頁一定沒開過（B18）
const pluginJobsShown = (job) => !!panels.settings.peek()?.pluginJobsShown(job);
let booting = true; // boot 還沒載完對話清單（applyPlugins 先不載 spec／grill 的執行紀錄）

function applyLook() {
  const se = S.settings;
  applyCurrentTheme();
  document.documentElement.style.setProperty('--ui', (se.uiScale || 100) / 100);
  document.documentElement.style.setProperty('--fs', (se.fontScale || 100) / 100);
  document.body.classList.toggle('tab-auto', !!se.tabAutoWidth);
  document.body.classList.toggle('tab-fill', se.tabColorFill !== false);
  applyTermSettings();
}
// 桌面側欄／資訊欄開關（#105）：方向看 panelShown（退場中＝已關），layout 按下當下就存；
// body 的 no-side／no-insp 何時切由 panelfx.js 決定（開＝立刻、關＝退場播完），版面真的變了才補一次 resize
function toggleLayout(k, cls) {
  const el = $(k === 'side' ? '#sidebar' : '#inspector');
  const show = !panelShown(el, document.body, cls);
  saveLayout({ [k]: show });
  setPanel(el, document.body, cls, show, { onLayout: () => requestAnimationFrame(() => window.dispatchEvent(new Event('resize'))) });
}

// 右上模型選單（claude 與 codex 分頁，#129；modelMenuOn）：claude 走 modelsel-map.js 的 modelMenu——alias 在上、設定勾選的固定 ID 收進「其他版本」（#127）、
// 目前對話的模型不管有沒有勾都列；對不到清單＝一行不可選的「目前：X（不在清單）」（#128）。codex 走 agentModelMenu（S.agentModels.codex，沒有就先去載）
function renderModelSel() {
  const ms = $('#model-sel'); const t = activeTab(); const c = currentConv();
  if (t && (isShell(t) || !modelMenuOn(t.agent))) { ms.replaceChildren(); ms.disabled = true; syncLiveUi(); return; } // Terminal 沒有模型
  const ag = (t && t.agent) || 'claude';
  const cur = (t && t.model) || (c && c.model) || agentPrefs(ag).model || 'default';
  if (ag !== 'claude') loadAgentModels(ag);
  const r = ag === 'claude' ? modelMenu({ models: S.models, shown: S.settings.modelShown ?? null, cur, fallback: S.models === FALLBACK_MODELS })
    : agentModelMenu({ models: S.agentModels[ag], cur });
  const opt = (m) => h('option', { value: m.value, title: m.desc }, m.name);
  ms.replaceChildren(...[...r.top.map(opt), r.other.length && h('optgroup', { label: '其他版本' }, r.other.map(opt)),
    r.missing && h('option', { value: r.missing.value, disabled: true }, r.missing.name)].filter(Boolean));
  for (const o of ms.options) if (o.value === r.selected) o.selected = true; // 不可選的那一行也要能設成選中（只表示現況）
  ms.disabled = !t || !t.alive;
  syncLiveUi();
}
// 沒有活著的對話分頁時，右上的用量徽章、模型選單與動作列都沒有對象可作用（動作列點了只會提示或複製到剪貼簿），直接藏起來。
// 跟 renderModelSel 分開：'tabs' 很頻繁（輸出中 busy 狀態一直切換），重建 <select> 會把展開中的選單關掉。
// claude 結束只發 'tabs' 不發 'active'，資訊欄裡送文字進對話的按鈕要靠這裡在活著與否改變時重繪。
// 特殊鍵列（#softkeys，觸控裝置才看得到）也一樣。動作列藏起來後 #terms 變高，tabs.js 的 ResizeObserver 會自己重新 fit。
let liveShown = null;
let liveNameShown = null; // 資訊欄顯示的 session 名稱（#147）：/rename 或換分頁後名稱變了才重畫，'tabs' 太頻繁不能每次都重畫
function syncLiveUi() {
  const t = activeTab(); const live = !!(t && t.alive);
  // Terminal 分頁（docs/AI/terminal.md）：沒有 agent 的用量與模型；動作列照留（只列 App 型動作，palette.js 的 visibleActions），特殊鍵列照留
  const agentLive = live && !isShell(t);
  $('#usage').hidden = !agentLive; $('#model-sel').hidden = !agentLive || !modelMenuOn(t.agent); $('#actionbar').hidden = !live; $('#softkeys').hidden = !live;
  if (liveShown !== null && live !== liveShown) renderInspector();
  liveShown = live;
  const nm = liveNameView(t)?.name ?? '';
  if (liveNameShown !== null && nm !== liveNameShown) renderInspector();
  liveNameShown = nm;
}
$('#model-sel').addEventListener('change', (e) => {
  const t = activeTab(); if (!t || !modelMenuOn(t.agent)) return;
  const v = e.target.value;
  const cmd = tuiCommand(tabTui(t), 'model'); if (!cmd) return toast('這個對話的 agent 不支援切換模型', { err: true });
  inject(`${cmd} ${v}`); t.model = v; toast(`已送出 ${cmd} ${v}`);
});

function renderJobs() {
  const live = [...S.jobs.values()].filter((j) => (j.status === 'running' || Date.now() - (j.endedAt || 0) < 8000) && !(j.kind === 'plugin' && pluginJobsShown(j)));
  $('#jobs').replaceChildren(...live.map((j) => h('div.jobchip', { class: j.status === 'running' ? '' : j.status === 'done' ? 'done' : 'error', title: [j.label, j.message, j.error].filter(Boolean).join('\n') },
    j.status === 'running' ? withIcon('loader-circle', j.label, 'spin') : j.status === 'done' ? withIcon('check', j.label, 'ok') : withIcon('triangle-alert', j.label, 'danger'),
    j.status === 'running' && h('button', { title: '取消', 'aria-label': '取消', on: { click: () => api.post(`/api/jobs/${j.id}/cancel`) } }, icon('x')))));
}
bus.on('plugin-jobs-shown', () => renderJobs());
bus.on('ws:job', ({ job }) => {
  const prev = S.jobs.get(job.id); S.jobs.set(job.id, job); renderJobs();
  if (prev?.status === 'running' && job.status !== 'running') {
    setTimeout(renderJobs, 8100);
    if (job.status === 'done' && job.kind === 'harvest') {
      const w = job.result?.written || [];
      toast(w.length ? `已寫入 ${w.length} 篇技術筆記：${w.map((x) => (x.mode === 'merge' ? '（合併）' : '') + x.title).join('、')}` : '這段對話沒有可沉澱的技術點', { ms: 6000 });
    } else if (job.status === 'done' && job.kind === 'aitheme') {
      const r = job.result || {};
      loadSettings().then(() => bus.emit('themes-changed'));
      const notes = [r.fixed?.length && `自動修正 ${r.fixed.length} 個字色的對比`, r.missing && `${r.missing} 色沿用底稿`, ...(r.warnings || [])].filter(Boolean);
      toast(`已生成自訂模板「${r.name}」${r.applied ? '並套用' : ''}${notes.length ? '（' + notes.join('、') + '）' : ''}`, { ms: 7000 });
    } else if (job.status === 'done' && job.kind === 'visualize') {
      const r = job.result || {};
      toast(`已${r.replaced ? '覆寫（舊檔已備份）' : '產出'}：${String(r.file || '').split(/[\\/]/).pop()}`, { ms: 6000 });
    } else if (job.status === 'done' && job.kind === 'reorganize') {
      const r = job.result || {};
      toast(r.changed ? `已整理：${r.before.length} 筆 → ${r.after.length} 筆（未 push，細節看資訊欄）` : '整理完沒有變動', { ms: 7000 });
      bus.emit('git-reorganized', r);
    } else if (job.status === 'done' && job.kind === 'autotitle') { // 右鍵「AI 命名」（#85）；自動命名（autoname）完成不跳
      if (job.result?.title) toast('新標題：' + job.result.title);
      loadConvs(true);
    } else if (job.kind === 'autoname') { /* 自動命名：成功看側欄，失敗不吵（每個新對話都會跑一次） */
    } else if (job.kind === 'plugin' && pluginJobsShown(job)) { /* 插件頁開著：結果已畫在頁內 */
    } else if (job.status === 'done' && job.kind === 'plugin') toast(`${job.label} 完成。${job.result?.note || ''}`, { ms: 6000 });
    else if (job.status === 'error') toast(`${job.label} 失敗：${job.error}`, { err: true, ms: 6000 });
    if (job.kind === 'plugin') bus.emit('plugins-changed');
  }
});

// 關閉的插件只藏前端入口；資料面由伺服器閘控
// 整個插件就是一項背景工作的入口（vibe、spec、需求問答的面板版）：沒有 runner 做得到時一起藏（#116；插件 id＝背景工作 id）；plug.bg 在 store.js（升級按鈕共用；規則在 registry-map.js 的 bgOf）
function applyPlugins() {
  $('#issues-btn').classList.toggle('hide', !plug.on('handoff.issues-btn'));
  $('#kb-btn').classList.toggle('hide', !plug.on('knowledge.kb-btn'));
  $('#req-btn').classList.toggle('hide', !reqVisible(plug.bg, 'top'));
  // 執行紀錄（頂列按鈕狀態、ws:spec／ws:grill-run）：boot 期間先不載，對話清單畫出後補一次（T-013 AC9.16）；之後的 settings／agent 事件照舊
  for (const k of runsToLoad({ booting, grill: plug.on('grill'), spec: plug.on('spec') })) (k === 'grill' ? loadGrillRuns : loadSpecRuns)();
  renderEmpty();
}
async function reloadForPlugins() {
  await Promise.all([loadSettings(), loadRegistry()]); // 使用者包裝上或移除時 registry 跟著變（T-011）
  await Promise.all([loadConvs(true), loadIssues(), loadActions()]);
  renderInspector(); bus.emit('plugins-changed');
}

// 一個 agent 都沒啟用（R13、AC9.5）：新對話按鈕改說明「還沒有啟用任何 agent」（按下由 openNewConversation 開 Agent 頁）；只在這個狀態變了才重畫。
// #new-btn 換回來時放回原本的節點（只用 claude 時 DOM 與改動前逐字相同）
let noAgent = false, newBtnOrig = null;
function syncNoAgent() {
  const none = noAgentEnabled(S.agents, S.settings);
  if (none === noAgent) return;
  noAgent = none;
  const btn = $('#new-btn');
  btn.classList.toggle('no-agent', none); // 字變長：側欄底列換行、這顆佔一整列（style.css）
  if (none) { newBtnOrig = [...btn.childNodes]; btn.title = NO_AGENT_TEXT; btn.replaceChildren(withIcon('settings', '還沒有啟用任何 agent')); }
  else { btn.removeAttribute('title'); if (newBtnOrig) btn.replaceChildren(...newBtnOrig); }
  renderEmpty();
}
function renderEmpty() {
  const box = $('#empty'); if (T.tabs.length) return;
  // 「恢復上次開著的」是主視窗的分頁（伺服器的 openTabs）；分頁拖出來的額外視窗不提供（#67）
  const reopen = WIN.extra ? [] : (S.app.openTabs || []).map((id) => S.byId.get(id)).filter((c) => c && c.state === 'recent');
  box.replaceChildren(...[
    h('h2', '今天要做什麼？'),
    h('div.row', h('button.primary', { on: { click: () => { track('tab.new'); openNewConversation(); } } }, noAgent ? withIcon('settings', NO_AGENT_TEXT) : withIcon('plus', '新對話')), h('button', { on: { click: () => { track('palette.open'); openPalette(); } } }, withIcon('search', keyHint('搜尋（Ctrl+K）'))), plug.on('knowledge.empty-kb') && h('button', { on: { click: () => { track('kb.open'); openKnowledge(); } } }, withIcon('library', '知識庫')), reqVisible(plug.bg, 'empty') && h('button', { on: { click: (e) => { const r = e.currentTarget.getBoundingClientRect(); reqMenu(r.left, r.bottom + 4, 'empty'); } } }, withIcon('sparkles', '需求'))),
    reopen.length ? h('div.row', h('button', { on: { click: async () => { track('conv.resume'); for (const c of reopen) await openConversation(c); } } }, withIcon('rotate-ccw', `恢復上次開著的 ${reopen.length} 個對話`))) : null,
    noAgent ? null : renderHome(), // 工作區首頁四區（T-041，ui/home.js）；一個 agent 都沒啟用時只留入口
  ].filter(Boolean));
}

// 手機版面的「更多」：頂列放不下的入口收在這裡，只列目前有顯示的（插件關著、沒有活著的對話時不列）
function moreMenu(btn) {
  const r = btn.getBoundingClientRect(); const at = (items) => menu(r.right, r.bottom + 4, items);
  const ms = $('#model-sel'); const cur = ms.selectedOptions[0];
  const pc = peerMoreItem(btn);
  at([
    pc,
    pc && 'sep',
    { icon: 'plus', label: '新對話', fn: () => openNewConversation(), track: 'tab.new' },
    plug.on('knowledge.more-kb') && { icon: 'library', label: '知識庫', fn: () => openKnowledge(), track: 'kb.open' },
    plug.on('handoff.more-issues') && { icon: 'clipboard-list', label: '待辦', fn: () => run('issues') },
    reqVisible(plug.bg, 'more') && { icon: 'sparkles', label: '需求', fn: () => reqMenu(r.right, r.bottom + 4, 'more') },
    plug.on('feedback.more-feedback') && { icon: 'bug', label: '回報問題／提供意見', fn: () => openFeedback(), track: 'feedback.open' },
    !ms.hidden && !ms.disabled && 'sep',
    // 模型選單在手機頂列放不下：改成第二層選單，選了之後交回原本的 <select>（送 /model 的邏輯只有一份）
    // optgroup（其他版本）前加分隔線；不可選的那一行（不在清單，#128）照樣列出但按不了
    !ms.hidden && !ms.disabled && { icon: 'cpu', label: `模型：${!cur ? '' : cur.disabled ? `${cur.value}（不在清單）` : cur.textContent}`, fn: () => at([...ms.children].flatMap((el) => (el.tagName === 'OPTGROUP' ? ['sep', ...el.children] : [el])).map((o) => (o === 'sep' ? o : { icon: o.value === ms.value ? 'check' : '', label: o.textContent, disabled: o.disabled, fn: () => { if (o.disabled || o.value === ms.value) return; ms.value = o.value; ms.dispatchEvent(new Event('change')); } }))) },
  ]);
}

// 「需求」選單（T-042）：四個深度依 req-map.js 的 reqItems（各表面自己的閘控 key）產生；開選單本身不計數，
// 選了某項才記那個深度既有的 id（vibe.open／grill.open／spec.open），再開面板（經 lazyCall 包裝，載不到只 toast、下次可重試）
// 各項帶自己那一級的狀態點（D6：進行中 working、等你 ready），和需求鈕同一份彙整
function reqMenu(x, y, surface) {
  const open = { openVibe, openGrillRuns, openSpec };
  const REQ_ICON = { vibe: 'sparkles', grill: 'circle-help', spec: 'compass', auto: 'zap' };
  const { dots } = reqStatus(reqByKind, plug.bg, booting);
  menu(x, y, reqItems(plug.bg, surface).map((it) => ({
    icon: REQ_ICON[it.k], label: it.label, sub: it.sub, dot: dots[it.k],
    fn: () => { track(it.track); return it.pre ? open[it.open](it.pre) : open[it.open](); },
  })));
}

// 需求鈕的狀態（T-042 R6）：三個面板只經 bus 'req:status' 回報自己那一級 {kind, working, ready}，不碰需求鈕 DOM；
// 這裡記住各 kind 最後一次回報（boot 期間也照記），交給 reqStatus 彙整（top 表面的 gate；booting 只影響畫面）。
// 任一級進行中 → .working（脈動）、任一級等你 → .ready（紅點）；插件開關或 runner 變動（settings／agent）跟著重畫，boot 結束重畫一次
const reqByKind = {};
function applyReqStatus() {
  const st = reqStatus(reqByKind, plug.bg, booting);
  const b = $('#req-btn'); if (!b) return;
  b.classList.toggle('working', st.working); b.classList.toggle('ready', st.ready);
}
bus.on('req:status', ({ kind, working, ready } = {}) => { if (!['vibe', 'grill', 'spec'].includes(kind)) return; reqByKind[kind] = { working: !!working, ready: !!ready }; applyReqStatus(); });
bus.on('settings', () => applyReqStatus());
bus.on('agent', () => applyReqStatus());

// 使用計數（T-034 R8）：run() 是快捷鍵、命令面板、#issues-btn 這類入口的唯一記錄點，同一功能共用 id；走 run() 的入口不另外 track
const CMD_USAGE = { palette: 'palette.open', new: 'tab.new', 'close-tab': 'tab.close', 'next-tab': 'tab.next', 'prev-tab': 'tab.prev', 'toggle-side': 'sidebar.toggle', 'toggle-insp': 'inspector.toggle', kb: 'kb.open', issues: 'handoff.open', settings: 'settings.open' };
const run = (cmd) => { track(CMD_USAGE[cmd]); return ({
  palette: () => openPalette(),
  new: () => openNewConversation(),
  'close-tab': () => T.active && closeTab(T.active),
  'next-tab': () => cycle(1),
  'prev-tab': () => cycle(-1),
  // 手機版面：側欄是抽屜、資訊欄是全螢幕圖層，開合不寫進 layout（見 mobile.js）
  'toggle-side': () => (isMobile() ? toggleDrawer() : toggleLayout('side', 'no-side')),
  'toggle-insp': () => (isMobile() ? toggleMobileInspector() : toggleLayout('insp', 'no-insp')),
  kb: () => plug.on('knowledge.kb') && openKnowledge(),
  issues: () => plug.on('handoff.issues') && openTaskTab(currentConv()?.projectCwd || activeTab()?.cwd),
  settings: () => openSettings(),
})[cmd]?.();
};
// 插件指令（T-038 R11）：名稱、when 閘控的插件 key、使用計數 id 讀 action-registry-map 的 PLUGIN_COMMANDS；
// 經 run() 的指令（viaRun）由 run() 記錄，其餘在這裡依 registry 的 track 記一次（沒有 track 的不記）
const PLUG_BG = new Set(['vibe.vibe', 'spec.spec', 'grill.grill']); // 這幾包用 plug.bg 判斷，其餘用 plug.on
const pc = (key, fn, { keys, viaRun } = {}) => {
  const c = PLUGIN_COMMANDS.find((x) => x.run === key);
  return { name: c.name, ...(keys && { keys }), when: () => (PLUG_BG.has(c.when) ? plug.bg(c.when) : plug.on(c.when)), run: () => { if (!viaRun && c.track) track(c.track); return fn(); } };
};
setCommands([
  { name: '新對話', keys: keyHint('Ctrl+Shift+N'), run: () => run('new') },
  pc('knowledge.kb', () => run('kb'), { keys: keyHint('Ctrl+Shift+L'), viaRun: true }),
  pc('handoff.issues', () => run('issues'), { viaRun: true }),
  { name: '設定：插件管理', run: () => { track('settings.open'); openSettings('插件'); } },
  pc('vibe.vibe', () => openVibe()),
  pc('spec.spec', () => openSpec()),
  pc('grill.grill', () => openGrillRuns()),
  pc('feedback.feedback', () => openFeedback()),
  { name: '設定', run: () => run('settings') },
  { name: '設定：動作管理', run: () => { track('settings.open'); openSettings('動作'); } },
  { name: '設定：Claude 帳號與長效 token', when: () => featureOn('account', 'claude'), run: () => { track('settings.open'); openSettings('Agent', { agent: 'claude', focus: 'account' }); } }, // claude 專屬（#86）；在 Agent 頁的 Claude 列（#120），claude 啟用就列、不看目前分頁
  { name: '設定：外觀與配色模板', run: () => { track('settings.open'); openSettings('外觀'); } },
  { name: '切換深色／淺色主題', run: () => import('./store.js').then((m) => m.saveSettings({ theme: S.settings.theme === 'dark' ? 'light' : 'dark' })) },
  { name: '顯示／隱藏側欄', keys: keyHint('Ctrl+Shift+B'), run: () => run('toggle-side') },
  { name: '顯示／隱藏脈絡', keys: keyHint('Ctrl+Shift+I'), run: () => run('toggle-insp') },
  { name: '關閉目前分頁', keys: keyHint('Ctrl+Shift+W'), run: () => run('close-tab') },
  { name: '重新整理對話清單', run: () => loadConvs(true).then(() => toast('已重新整理')) },
  pc('knowledge.kb-reindex', () => api.post('/api/knowledge/reindex').then((r) => toast(r.ok ? `索引已更新（${r.count} 篇）` : r.error))),
  { name: '在家目錄開新對話（不選目錄）', run: () => startConversation({ cwd: 'home' }) },
]);

function renderUpdateDot() {
  const on = updateNotify();
  $('#settings-btn').classList.toggle('has-dot', updateUnseen());
  const id = updateId();
  if (on && shouldToastUpdate(id)) { markUpdateToasted(id); toast('工作台有新版本，到「設定 → 關於」查看', { ms: 5000 }); }
}

async function boot() {
  await loadSettings(); applyLook(); applyPlugins(); syncNoAgent();
  const lay = layoutState();
  document.body.classList.toggle('no-side', !lay.side);
  document.body.classList.toggle('no-insp', !lay.insp);
  wireTabEvents(); wireGrill(); wireSidebar(); wireInspector(); wireResizers(); wireKeys(run); wireMobile(); wireSoftKeys(); wireScrollBottom(); wireIconAnim(); wirePeers(); wireQuota(); wireCacheHint(); wireHandoffFull();
  // agent 徽章（#82）跟著「啟用哪些 agent」：集合變了才補重畫分頁與資訊欄（側欄本來就每次重畫，#92），只用 claude 時行為不變。
  // 新啟用的 agent 的動作清單預先載入（#92；快取都有了就不發請求）
  let badges = badgesKey();
  let sessShown = S.settings.sessionInfo !== false; // 資訊欄的 SESSION 分類（#147）：開關後馬上重畫，不等下一次 'convs'
  // 模型選單只在 modelShown 真的變了才重建（重建 <select> 會關掉展開中的選單；其他前端存設定也會廣播 'settings'）
  let shownSig = JSON.stringify(S.settings.modelShown ?? null);
  bus.on('settings', () => { const sig = JSON.stringify(S.settings.modelShown ?? null); if (sig !== shownSig) { shownSig = sig; renderModelSel(); } syncNoAgent(); applyLook(); applyPlugins(); renderSidebar(); if (badgesKey() !== badges) { badges = badgesKey(); renderTabs(); renderInspector(); } if ((S.settings.sessionInfo !== false) !== sessShown) { sessShown = !sessShown; renderInspector(); } preloadActions().catch(() => {}); });
  bus.on('app', () => { renderSidebar(); renderEmpty(); });
  bus.on('convs', () => { renderSidebar(); renderTabs(); renderEmpty(); renderModelSel(); });
  bus.on('tabs', () => { renderTabs(); renderSidebar(); renderEmpty(); syncLiveUi(); });
  // 工作區首頁（T-041）：worktasks 資料寫進快取後重畫首頁；可見判準＝沒有分頁（首頁看得到）或右欄任務頁看得到
  bus.on('worktasks', renderEmpty);
  setVisibleProbe(() => !T.tabs.length || taskVisible());
  // 作用中分頁的 agent → curAgent()；agent 真的變了才重抓那個 agent 的動作清單與釘選（#79）
  bus.on('active', () => { setTabAgent(activeTab()?.agent); renderSidebar(); renderModelSel(); renderInspector(); syncActionbarAgent(); });
  // 標成某些 agent 專屬的入口（#86）：頂列按鈕、待辦跟著換；資訊欄在 'active' 已重畫，用量額度卡自己聽（ui/quota.js）
  bus.on('agent', () => { loadActions(); applyPlugins(); loadIssues(); });
  bus.on('actions', renderActionbar);
  bus.on('models', renderModelSel);
  bus.on('agent-models', (id) => { if ((activeTab()?.agent || 'claude') === id) renderModelSel(); });
  bus.on('issues', () => { renderSidebar(); renderInspector(); });
  bus.on('cmd:new', () => openNewConversation());
  // ISSUES.md 沒有另外監看：Claude 改檔時對話 jsonl 也會變，順帶重抓；App 自己改的會推 'issues'
  bus.on('ws:changed', (m) => { if (m.what === 'conversations') { loadConvs(); loadIssues(); } else if (m.what === 'issues') loadIssues(); else if (m.what === 'plugins') reloadForPlugins(); });
  bus.on('ws:update', (m) => setUpdate(m.status));
  bus.on('update', renderUpdateDot);
  bus.on('app', renderUpdateDot);
  bus.on('ws:reload', () => location.reload());
  bus.on('ws-close', () => toast('與伺服器斷線，重新連線中…', { ms: 1500 }));
  // index.html 寫死的是 Windows 的 Ctrl；macOS 改成 Cmd（徽章用 ⌘，與 mac 慣例一致）
  if (IS_MAC) {
    $('#palette-btn').title = keyHint('Ctrl+K'); $('#palette-btn kbd').textContent = '⌘ K';
    $('#side-toggle').title = keyHint($('#side-toggle').title); $('#insp-toggle').title = keyHint($('#insp-toggle').title);
  }
  // 使用計數（T-034 R8）：直接開 openXxx、不經 run() 的入口在這裡 track；走 run() 的由 run() 記
  $('#palette-btn').onclick = () => { track('palette.open'); openPalette(); };
  $('#new-btn').onclick = () => { track('tab.new'); openNewConversation(); };
  $('#kb-btn').onclick = () => { track('kb.open'); openKnowledge(); };
  $('#issues-btn').onclick = () => run('issues');
  $('#req-btn').onclick = (e) => { const r = e.currentTarget.getBoundingClientRect(); reqMenu(r.left, r.bottom + 4, 'top'); };
  $('#settings-btn').onclick = () => { track('settings.open'); openSettings(); };
  $('#side-toggle').onclick = () => run('toggle-side');
  $('#insp-toggle').onclick = () => run('toggle-insp');
  $('#more-btn').onclick = (e) => moreMenu(e.currentTarget);
  await Promise.all([loadConvs(), loadActions(), loadIssues()]);
  markConvsLoaded(); // 對話清單第一次載完：首頁才畫接著上次／最近對話（之前一律當載入中，不閃空狀態）
  booting = false; applyPlugins(); applyReqStatus(); // 清單已畫出：背景載入需求面板的執行紀錄；需求鈕照 boot 期間記下的面板狀態重畫
  preloadActions().catch(() => {}); // 其他已啟用 agent 的動作清單（#92）：趕在 loadModels 這類可能很久的請求之前送出
  loadUpdate().catch(() => {});
  loadModels(); renderTabs(); renderEmpty(); renderInspector(); renderActionbar(); renderModelSel();
  await refreshForeign(); // 多視窗（#67）：主視窗的 ws:hello 要跳過其他視窗開著的分頁；不是 Electron 時立即返回
  connect();
  setInterval(() => { loadConvs(); loadIssues(); }, 30000); // 檔案監看的保險（也接住手改 ISSUES.md）
  api.get('/api/jobs').then((r) => { for (const j of r.jobs || []) S.jobs.set(j.id, j); renderJobs(); });
  window.cc = { S, T, activate, closeAllLayers }; // 除錯用
  // 一個 agent 都沒啟用（全新安裝本機沒找到任何 agent、或手改設定檔，R13／AC9.9）：第一個畫面就開「設定 → Agent」看安裝方式。
  // 分頁拖出來的額外視窗不開（主視窗那邊已經開了）
  if (noAgent && !WIN.extra) openSettings('Agent');
  else if (S.agents.firstRun && !WIN.extra) firstRunCheck().catch(() => {});
}
// 全新安裝的第一個畫面（AC12.7，#122）：預設 agent 還沒登入就先開「設定 → Agent」、展開那一列、捲到帳號區；已登入＝直接可以按新對話。
// 每次首次偵測只處理一次（localStorage cc2.firstRunSeen 記那次的時間；讀寫失敗＝照樣處理這一次）
async function firstRunCheck() {
  const KEY = 'cc2.firstRunSeen';
  let seen = null; try { seen = localStorage.getItem(KEY); } catch { /* 隱私模式 */ }
  const { onboardingAgent, loginOf } = await import('./agentpage-map.js');
  const { fetchAccount, hasAccount } = await import('./ui/agentaccount.js');
  const id = onboardingAgent(S.agents, S.settings, seen, { hasAccount });
  if (!id) return;
  try { localStorage.setItem(KEY, S.agents.firstRun.at); } catch { /* */ }
  const a = await fetchAccount(id);
  if (a && loginOf(id, a, S.settings).login) openSettings('Agent', { agent: id, focus: 'account' });
}
boot().catch((e) => { console.error(e); toast('啟動失敗：' + e.message, { err: true, ms: 10000 }); });
