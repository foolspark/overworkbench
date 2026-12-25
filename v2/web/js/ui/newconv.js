// newconv.js — 開新對話：選專案（常用＋近期）／瀏覽／自訂路徑，可選模型、思考強度與第一句話
import { h, toast, isElectron, icon, withIcon, keyHint, isModEnter } from '../util.js';
import { api, bus } from '../api.js';
import { S, agentPrefs, agentCan, loadModels, loadAgentModels } from '../store.js';
import { enabledAgents, agentLabel, defaultAgentOf, noAgentEnabled, NO_AGENT_TEXT, modelOptions } from '../agents-map.js';
import { filterShown } from '../modelsel-map.js';
import { lazyCall } from '../lazy.js';
const openSettings = (...a) => lazyCall('settings', 'openSettings', ...a); // 設定頁用到才載（T-013）
import { openLayer, ask } from './layer.js';
import { startConversation, openTerminal } from '../tabs.js';
import { busyText, withTakeover, STOP_TEXT, TAKEOVER_TEXT } from '../specdev-map.js';

const EFFORTS = [['default', 'CLI 預設'], ['low', 'low'], ['medium', 'medium'], ['high', 'high'], ['xhigh', 'xhigh'], ['max', 'max']];

export async function openNewConversation({ cwd = null, prefill = '' } = {}) {
  // 一個 agent 都沒啟用（R13 零啟用；所有「新對話」入口都經這裡）：不開對話框，說明並打開「設定 → Agent」
  if (noAgentEnabled(S.agents, S.settings)) { toast(NO_AGENT_TEXT, { err: true }); openSettings('Agent'); return; }
  // 模型清單晚到（codex 第一次開對話框、claude 更新後重問）：只重填模型下拉、保留已選的值。在第一個 await 之前訂閱，對話框關掉就取消
  let fillModels = null;
  const offs = [bus.on('agent-models', (id) => fillModels?.(id)), bus.on('models', () => fillModels?.('claude'))];
  const L = openLayer({ title: '新對話', onClose: () => offs.forEach((off) => off()) });
  if (enabledAgents(S.agents, S.settings).includes('claude')) loadModels().catch(() => {});
  const r = await api.get('/api/projects');
  const projects = r.projects || [];
  let sel = cwd || (S.settings.defaultCwd === 'home' ? '' : S.settings.defaultCwd === 'last' ? r.lastCwd || '' : S.settings.defaultCwd) || '';
  const list = h('div.nc-list');
  const custom = h('input.full', { type: 'text', placeholder: '或輸入路徑（空白＝家目錄）', value: sel, spellcheck: false });
  const draw = () => {
    list.replaceChildren(...projects.map((p) => {
      const star = h('button.star', { class: p.fav ? 'on' : '', title: p.fav ? '取消常用' : '設為常用', on: { click: async (e) => { e.stopPropagation(); p.fav = !p.fav; await api.post('/api/projects/fav', { cwd: p.cwd, fav: p.fav }); draw(); } } }, icon('star', p.fav ? 'fill' : ''));
      const el = h('div.nc-it', { class: sameDir(p.cwd, sel) ? 'sel' : '', title: p.cwd + (p.exists ? '' : '\n（資料夾已不存在）') },
        star, h('span.nm', p.name), h('span.p', p.exists ? p.cwd : [icon('triangle-alert', 'warn'), ' ' + p.cwd]));
      el.onclick = () => { sel = p.cwd; custom.value = p.cwd; draw(); };
      el.ondblclick = () => { sel = p.cwd; go(); };
      return el;
    }));
  };
  custom.addEventListener('input', () => { sel = custom.value.trim(); draw(); });
  const browse = isElectron ? h('button', { on: { click: async () => { const d = await api.get('/api/pick-dir?current=' + encodeURIComponent(sel)); if (d.dir) { sel = d.dir; custom.value = d.dir; draw(); } } } }, withIcon('folder-open', '瀏覽…')) : null;
  // agent（#81，spec R7）：啟用兩個以上才出現選單；預設＝settings.defaultAgent。只啟用 claude 時下面組出來的畫面與改動前相同
  const agentsOn = enabledAgents(S.agents, S.settings);
  let ag = defaultAgentOf(S.agents, S.settings);
  const picker = agentsOn.length > 1 ? h('select', agentsOn.map((id) => h('option', { value: id }, agentLabel(S.agents, id)))) : null;
  if (picker) { picker.value = ag; picker.onchange = () => { ag = picker.value; fill(); }; }
  const model = h('select'), effort = h('select');
  const modelF = h('label.nc-f', h('span.nc-lb', '模型'), model), effortF = h('label.nc-f', h('span.nc-lb', '思考強度'), effort);
  const first = h('textarea'); first.value = prefill;
  // 依選到的 agent 重填：模型清單（agents-map.js 的 modelOptions：claude＝本機 claude 的清單；codex＝本機 codex 的模型目錄（#130）；
  // 其他或拿不到＝只有「CLI 預設」，D10）、思考強度選項（adapter 的 efforts）、
  // 預設值取 settings.agents[id]（#79），欄位依 caps 顯示（只有出現 agent 選單時才看 caps：只有 claude 時一律照舊顯示）
  const setModels = (want) => {
    const opts = modelOptions(ag, S);
    // claude：只列設定裡要顯示的（#127；目前的預設值一律留著）
    model.replaceChildren(...(ag === 'claude' ? filterShown(opts, S.settings.modelShown ?? null, want) : opts).map((m) => h('option', { value: m.value, title: m.desc }, m.name)));
    model.value = want; if (model.value !== want) model.append(h('option', { value: want, selected: true }, want));
  };
  fillModels = (id) => { if (id === ag) setModels(model.value); };
  const fill = () => {
    const pref = agentPrefs(ag), info = S.agents.list.find((a) => a.id === ag);
    if (ag !== 'claude' && agentCan('model', ag)) loadAgentModels(ag);
    setModels(pref.model);
    effort.replaceChildren(...(info?.efforts ? [['default', 'CLI 預設'], ...info.efforts.map((v) => [v, v])] : EFFORTS).map(([v, t]) => h('option', { value: v }, t)));
    effort.value = pref.effort; if (info?.efforts && effort.value !== pref.effort) effort.value = 'default';
    if (picker) { modelF.hidden = !agentCan('model', ag); effortF.hidden = !agentCan('effort', ag); }
    first.placeholder = '想先讓 ' + who(ag) + ' 做什麼（' + keyHint('Ctrl+Enter') + ' 開始）';
  };
  fill();
  L.body.append(
    h('div.nc-lb', '工作目錄', projects.length ? h('span', '雙擊直接開始') : null),
    projects.length ? list : null,
    h('div.nc-row', custom, browse),
    h('div.nc-opts', { class: picker ? 'has-agent' : null }, picker && h('label.nc-f', h('span.nc-lb', 'Agent'), picker), modelF, effortF),
    h('label.nc-f.nc-first', h('span.nc-lb', '第一句話', h('span', '選填')), first));
  draw();
  const go = async () => {
    L.close();
    // 只有出現選單（或預設 agent 不是 claude）才帶 agent：只有 claude 時送出的訊息與改動前相同；藏起來的欄位不送（伺服器用該 agent 的預設）
    const pickOpt = picker || ag !== defaultAgentOf(S.agents, S.settings) ? { agent: ag } : {};
    const opts = { cwd: sel || 'home', model: modelF.hidden ? undefined : model.value, effort: effortF.hidden ? undefined : effort.value, prefill: first.value.trim() || undefined, ...pickOpt };
    let t = await startConversation(opts);
    if (t?.busy) {
      // 同一份 spec 已在別的分頁實做（T-010 R5、D16）：停止＝不開；接續＝結束舊分頁，用同一組設定重送，第一句結尾補接續指示
      const yes = await ask({ title: '這份 spec 正在實做', icon: 'triangle-alert', message: busyText(t.other), ok: TAKEOVER_TEXT, cancel: STOP_TEXT });
      if (yes !== true) return;
      t = await startConversation({ ...opts, prefill: withTakeover(opts.prefill), takeover: true });
    }
    if (t === null && S.pty) toast('開啟失敗', { err: true });
  };
  // 開 Terminal：同一個工作目錄開一個乾淨的 shell，不挑 agent、不帶模型與第一句話（docs/AI/terminal.md）
  const term = h('button.nc-term', { title: '在選定的工作目錄開一個乾淨的 shell（不跑 agent）', on: { click: () => { L.close(); openTerminal(sel || 'home'); } } }, withIcon('terminal', '開 Terminal'));
  L.setFoot(term, h('button', { on: { click: () => L.close() } }, '取消'), h('button.primary', { on: { click: go } }, '開始'));
  first.addEventListener('keydown', (e) => { if (isModEnter(e)) { e.preventDefault(); go(); } });
  custom.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  // 開啟後焦點一律在第一句話：工作目錄多半已預選好，打開就能直接打字
  setTimeout(() => first.focus(), 0);
}
// 第一句話提示裡的稱呼：claude 照舊「Claude」，其他取 label 的第一個字（Codex CLI → Codex）
const who = (id) => (id === 'claude' ? 'Claude' : agentLabel(S.agents, id).split(' ')[0]);
const sameDir = (a, b) => !!a && !!b && a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();
