// agentpage.js — 設定 → Agent 頁（#120，spec T-002 R15、R16、D26、D28、附錄 C；版面依使用者定版的 docs/specs/T-002/agent-settings-mock.html）。
// 一個 agent 一列（開關＋徽章＋名稱＋一行狀態＋展開箭頭），點列展開就是它的細項：帳號區 → 對話模型、思考強度 →「進階」（收合）。
// 沒有另外的細項區；說明一律收進 info 提示（infotip.js）。列的狀態、展開規則、指令與版本、背景工作段的判斷在純邏輯 agentpage-map.js。
// 每一列的請求以那一列的 agent 為準（帳號區帶 x-cc-agent: <那一列>，AC11.5）。偵測走 /api/agents/detect（GET 不執行沒啟用的 agent 的指令；
// claude 的 GET 一律不執行 claude）；「重新檢查」、打開開關才 POST。claude 沒啟用時不查帳號、不取模型清單（AC9.6）；
// codex／gemini 的帳號（#122）只在啟用中、偵測過關之後才查（沒啟用的 agent 的指令一律不碰）。
import { h, toast, copyText, icon, withIcon } from '../util.js';
import { api } from '../api.js';
import { S, loadModels, loadAgentModels, featureOn } from '../store.js';
import { peersData } from './peers.js';
import { infoTip, closeTips } from './infotip.js';
import { save, irow, sel, chk, warnBox } from './setform.js';
import { accountArea, authAdvancedRow, fetchAccount, lastAccount, accountFresh, agentLogin, hasAccount } from './agentaccount.js';
import { enabledAgents, newConvAgent, agentLabel, installCmds, modelOptions } from '../agents-map.js';
import { filterShown, shownRows, toggleShown } from '../modelsel-map.js';
import { rowsOf, expandOf, showNewConvDefault, cmdViewOf, advOpen, upgradeCmds, bgViewOf, parseCards, CARDS_KEY, COMPACT_OPTS } from '../agentpage-map.js';

// 開啟的副作用要講清楚（使用者定案：預設關）
const CODEX_LIVE_HINT = '連本機的 codex app-server daemon，讓分頁與側欄顯示 codex 的即時狀態（思考中、等你授權）；副作用：daemon 剛啟動時若工作台比 codex 先連上，之後這個 daemon 上的對話來源（originator）都會被記成 overworkbench。關閉時依終端輸出推測狀態。';

const EFFORTS = [['default', 'CLI 預設'], ['low', 'low'], ['medium', 'medium'], ['high', 'high'], ['xhigh', 'xhigh'], ['max', 'max']];
const status = {}; // { <id>: { detect, account, checking } }：跨重畫保留，先畫上次結果
let openNext = null; // 剛打開開關的那一列：下一次畫頁時展開（不寫進 cc2.agentCards——打開開關不算手動展開）
const advAuto = new Set(); // 這次執行中「進階」自動展開過的列（AC12.3 展開一次：第一次自動展開時記 '<id>:adv'=false，下次開 App 就收合）

// ── 收合狀態（localStorage；讀寫失敗＝當作沒有手動紀錄）──
const readCards = () => { try { return parseCards(localStorage.getItem(CARDS_KEY)); } catch { return {}; } };
const writeCard = (k, v) => { const c = readCards(); c[k] = v; try { localStorage.setItem(CARDS_KEY, JSON.stringify(c)); } catch { /* 隱私模式：這次照樣展開／收合，只是不記 */ } };

const claudeOn = () => featureOn('account', 'claude'); // claude 已啟用（c 類閘：以 claude 為準，不看目前分頁）
// 這一列要不要查帳號：claude 看 c 類閘；其他要啟用中、而且有帳號區（偵測過關由呼叫端判斷）
const acctOn = (id) => (id === 'claude' ? claudeOn() : hasAccount(id) && enabledAgents(S.agents, S.settings).includes(id));
const isRemote = () => peersData()?.remote === true; // 遠端裝置不能設指令路徑、登入方式與金鑰（伺服器也會擋，#79、#121）
const copyBtn = (c) => h('button.icon', { title: '複製', 'aria-label': `複製：${c}`, on: { click: () => { copyText(c); toast('已複製', { ms: 1200 }); } } }, icon('copy'));
const cmdList = (cmds) => h('div.ag-cmds', cmds.map((c) => h('div.ag-cmd', h('code', c), copyBtn(c))));
// claude 的模型清單下拉選項（S.models：本機 claude 的 /model 清單；還沒回來時是 store 的內建清單）
// claude 的模型下拉：只列設定裡要顯示的（#127；keep＝目前的設定值一律留著）
const claudeModelOpts = (keep) => filterShown(S.models, S.settings.modelShown ?? null, keep).map((m) => [m.value, m.value === 'default' ? 'CLI 預設' : `${m.name}${m.desc ? '（' + m.desc + '）' : ''}`]);
// 沒有模型清單的 agent：自由輸入模型名稱，空白＝'default'（CLI 預設）。onSave(值) 存檔
const freeModel = (value, ariaLabel, onSave) => {
  const i = h('input', { type: 'text', value: value && value !== 'default' ? value : '', placeholder: 'CLI 預設', spellcheck: false, 'aria-label': ariaLabel, style: { width: '200px' } });
  i.onchange = () => onSave(i.value.trim() || 'default');
  return i;
};

/**
 * b＝要畫進去的容器；redraw(soft)＝整頁重畫；opts.focus＝{ agent, focus }（舊頁名「帳號」「模型」→ 展開那一列並捲到那一塊）
 */
export async function agentsPage(b, redraw, go, { focus = null } = {}) {
  const info = S.agents;
  if (!info.list.length) { b.append(h('div.dim', '沒有可用的 agent。')); return; }
  const cards = new Map(); // id → 目前畫在頁上的那張卡片
  const listEl = h('div.ag-list');
  let focusId = focus?.agent || openNext || null; openNext = null;

  const rows = () => rowsOf(info, S.settings, status);
  const drawCard = (id) => {
    const all = rows(), row = all.find((r) => r.id === id); if (!row) return;
    const ex = expandOf(all, readCards(), focusId)[id];
    const el = card(row, ex);
    const old = cards.get(id);
    if (old && old.parentNode === listEl) old.replaceWith(el); else listEl.append(el); // 不看 isConnected：soft 重畫時整頁還沒掛上去
    cards.set(id, el);
  };
  const drawAll = () => { for (const r of rows()) drawCard(r.id); };
  // 只有列上狀態變了（帳號查回來、偵測回來）：焦點在那一列的細項裡（正在輸入）就只換列頭，不打斷輸入
  const refreshCard = (id) => {
    const el = cards.get(id);
    if (el && el.querySelector('.ag-detail')?.contains(document.activeElement)) {
      const row = rows().find((r) => r.id === id); if (row) el.querySelector('.ag-head .ag-st')?.replaceWith(statusEl(row)); return;
    }
    drawCard(id);
  };

  // 模型清單（#130）：只有啟用、偵測過關、caps.model 的非 claude agent 才取（伺服器對沒啟用的也回空清單）。
  // 回來且變了只換「對話模型」那個下拉（不重畫整列：焦點在細項裡也照樣更新，不打斷輸入）
  const modelSel = (id) => { const s = sel(modelOptions(id, S).map((m) => [m.value, m.name]), S.settings.agents?.[id]?.model || 'default', (v) => save({ agents: { [id]: { model: v } } })); s.dataset.role = 'model-sel'; return s; };
  const loadModelsFor = (id, r, refresh = false) => {
    if (id === 'claude' || !r?.enabled || !r.result?.ok || !info.list.find((a) => a.id === id)?.caps?.model) return;
    const had = S.agentModels[id];
    loadAgentModels(id, { refresh }).then(() => {
      if (S.agentModels[id] === had) return;
      const old = cards.get(id)?.querySelector('[data-role="model-sel"]');
      if (old && old !== document.activeElement) old.replaceWith(modelSel(id));
    });
  };
  const recheck = async (id) => {
    status[id] = { ...status[id], checking: true }; refreshCard(id);
    const r = await api.post('/api/agents/detect', { id }, { agent: id });
    status[id] = { ...status[id], checking: false, ...(r.ok ? { detect: r } : {}) };
    if (!r.ok) toast(r.error || '檢查失敗', { err: true });
    if (r.ok && acctOn(id) && (id === 'claude' || r.result?.ok)) loadAccount(id, true);
    if (r.ok) loadModelsFor(id, r, true); // 剛裝好／升級好再檢查：模型目錄可能變了
    drawCard(id);
  };
  const loadAccount = async (id, fresh = false) => {
    if (!acctOn(id)) return;
    if (!status[id]?.account && lastAccount(id)) status[id] = { ...status[id], account: lastAccount(id) };
    const will = fresh || !accountFresh(id); // 真的要跑狀態查詢：先畫上次結果＋「更新中…」
    if (will && status[id]?.account) { status[id] = { ...status[id], refreshing: true }; refreshCard(id); }
    const a = await fetchAccount(id, { fresh });
    status[id] = { ...status[id], refreshing: false };
    if (!a) return; // 中止（換頁、關設定）
    status[id] = { ...status[id], account: a };
    refreshCard(id);
  };

  function statusEl(row) {
    const s = row.status;
    return h('span.ag-st', { class: s.cls }, s.text, s.login ? [' · ', h('button.ag-login', { type: 'button', disabled: isRemote(), on: { click: (e) => { e.stopPropagation(); agentLogin(row.id); } } }, '按這裡登入')] : null);
  }

  function card(row, ex) {
    const id = row.id, a = info.list.find((x) => x.id === id);
    const sw = h('input.ag-sw', { type: 'checkbox', 'aria-label': `啟用 ${row.label}` });
    sw.checked = row.enabled; sw.disabled = row.toggle.disabled;
    sw.addEventListener('click', (e) => e.stopPropagation());
    sw.onchange = async () => {
      const v = sw.checked;
      const r = await save({ agents: { [id]: { enabled: v } } });
      if (!r.ok) { sw.checked = !v; return; } // 被拒絕（最後一個，D18）：回到原狀
      if (v) { openNext = id; await recheck(id); if (id === 'claude') loadModels(); }
      redraw(true); // 啟用的集合變了：其他列的開關（最後一個）、新對話預設、背景工作段都要重算
    };
    const badge = row.badge ? h('span.abadge.ag-badge', { 'aria-hidden': 'true' }, icon(row.badge.icon)) : h('span.ag-badge');
    if (row.badge) badge.style.setProperty('--agent-color', row.badge.color);
    const canToggle = row.expandable && !ex.forced;
    const chev = icon('chevron-right', 'ag-chev'); if (!canToggle) chev.classList.add('hidden');
    const head = h('div.ag-head', { role: canToggle ? 'button' : 'group', tabindex: canToggle ? '0' : null, 'aria-expanded': row.expandable ? String(ex.open) : null, 'aria-label': canToggle ? `${row.label}：${ex.open ? '收合' : '展開'}細項` : null },
      sw, badge, h('span.ag-grow', h('span.ag-name', row.label), statusEl(row)), row.toggle.hint ? infoTip(row.toggle.hint, `${row.label} 的開關說明`) : null, chev);
    const toggle = () => { const had = document.activeElement === head; writeCard(id, !ex.open); if (focusId === id) focusId = null; drawCard(id); if (had) cards.get(id)?.querySelector('.ag-head')?.focus(); }; // 鍵盤操作的焦點留在新的列頭
    if (canToggle) {
      head.addEventListener('click', (e) => { if (e.target.closest('input, button, a, select')) return; toggle(); });
      head.addEventListener('keydown', (e) => { if (e.target !== head) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    }
    const el = h('div.ag-card', { class: [ex.open ? 'open' : '', row.installed === false && !row.enabled ? 'absent' : ''].join(' '), dataset: { agent: id } }, head);
    if (ex.open) el.append(detail(row, a));
    return el;
  }

  // 帳號區的 ctx：changed＝存／清金鑰、登入登出後重查帳號；redraw＝只重畫這一列（選定方式、輸入錯誤、測試結果）
  const acctCtx = (id, label) => ({ label, account: status[id]?.account || null, refreshing: !!status[id]?.refreshing, remote: isRemote(),
    changed: () => loadAccount(id, true), redraw: () => drawCard(id) });

  function detail(row, a) {
    const id = row.id, label = row.label, d = status[id]?.detect || null, cfg = S.settings.agents?.[id] || {};
    const box = h('div.ag-detail');
    const recheckBtn = (text = '重新檢查') => h('button', { on: { click: () => recheck(id) } }, withIcon('refresh-cw', text));
    // 沒裝（不論啟用與否）：安裝方式＋「安裝好了，重新檢查」（D26 (b)）；找到後開關變可用，不自動啟用
    if (row.installed === false) {
      const cmds = installCmds(id, S.platform);
      box.append(irow('安裝方式', [cmds.length ? cmdList(cmds) : h('span.dim', '請照官方文件安裝'), recheckBtn('安裝好了，重新檢查')], '指令在這台電腦的終端機執行（工作台不代跑）。裝好後按「安裝好了，重新檢查」。'));
      if (!row.enabled) return box;
    }
    const v = cmdViewOf(label, d, cfg), remote = isRemote();
    const picker = () => {
      const s = sel(v.picker.options.map((o) => [o.path, `${o.path}　${o.version || '版本不明'}${o.ok ? '' : '（不符合）'}${o.current ? '（使用中）' : ''}`]), v.picker.options.find((o) => o.current)?.path || v.picker.options[0].path,
        async (p) => { await save({ agents: { [id]: { bin: p } } }); await recheck(id); });
      s.disabled = remote; s.setAttribute('aria-label', `${label} 用哪一支指令`);
      return irow('找到多個版本', s, remote ? '只能在這台電腦上選。' : `PATH 上有多支 ${id}：選一支寫進設定（環境變數 CC_${id.toUpperCase()}_BIN 優先於這裡）。`);
    };
    // ① 帳號區的位置：需要處理時換成對應的處理方式（D28），否則是帳號區
    if (row.enabled && row.installed !== false) {
      if (v.problem === 'old') box.append(irow('版本太舊', [h('span', `目前 ${v.version || '?'}`), cmdList(upgradeCmds(id, S.platform)), recheckBtn('升級好了，重新檢查')], v.message || '升級後按「重新檢查」。'));
      else if (v.problem === 'broken') box.append(irow('無法執行', [h('span.warn', v.message || `無法執行 ${id}`), recheckBtn()]));
      if (v.picker?.urgent) box.append(picker());
      if (d?.notice) box.append(warnBox(d.notice)); // 存檔那邊要使用者處理的事（gemini：還沒有 projects.json，#87；只對已啟用的回）
      if (!v.problem || v.problem === 'ok') {
        const acct = h('div.ag-acct-wrap', { dataset: { part: 'account' } }, accountArea(id, acctCtx(id, label)));
        box.append(acct);
      }
    }
    // ② 對話模型、思考強度（caps 沒有的不列）
    const models = h('div', { dataset: { part: 'model' } });
    if (id === 'claude') {
      models.append(irow('對話模型', sel(claudeModelOpts(cfg.model), cfg.model, (v) => save({ agents: { [id]: { model: v } } })), '開新對話時帶的 --model；右上下拉可切換目前對話的模型。'),
        irow('思考強度', sel(EFFORTS, cfg.effort, (v) => save({ agents: { [id]: { effort: v } } })), '開新對話時帶的 --effort。'));
    } else {
      // 有模型清單的 agent（codex，#130）列出清單；沒有（gemini，D10）或還沒拿到＝只有 CLI 預設。清單外的名稱照樣在「進階」輸入
      if (a?.caps?.model) models.append(irow('對話模型', modelSel(id), `沒設定＝用 ${label} 自己的預設。清單裡沒有的模型，在「進階」輸入名稱。`));
      if (a?.caps?.effort && a.efforts?.length) models.append(irow('思考強度', sel([['default', 'CLI 預設'], ...a.efforts.map((e) => [e, e])], cfg.effort, (v) => save({ agents: { [id]: { effort: v } } })), '開新對話時帶的思考強度。'));
    }
    box.append(models);
    // codex 即時狀態（docs/AI/livestatus.md「codex」）：預設關，只有勾了才連 daemon；切換立即生效（伺服器 storeWatch.sync：關＝斷線、分頁退回依輸出推測）
    // 遠端裝置不能開關（伺服器也會擋，403）：會連這台電腦的 daemon，同用量額度只能在本機動
    if (id === 'codex') {
      const live = chk(S.settings.codexLive === true, (v) => save({ codexLive: v })); live.disabled = isRemote();
      box.append(irow('即時狀態', live, isRemote() ? `只能在這台電腦上開關。${CODEX_LIVE_HINT}` : CODEX_LIVE_HINT));
    }
    // ③ 進階（預設收合；自訂路徑不在 PATH 候選裡時展開一次，AC12.3）
    const saved = readCards();
    if (typeof saved[`${id}:adv`] !== 'boolean' && v.customBin?.open) { advAuto.add(id); writeCard(`${id}:adv`, false); } // 自訂路徑：這次展開、記下來，下次開 App 不再自己打開
    const adv = h('details.ag-adv', { open: advAuto.has(id) || advOpen(saved, id, v) });
    adv.addEventListener('toggle', () => { advAuto.delete(id); writeCard(`${id}:adv`, adv.open); });
    const inner = h('div.ag-adv-b');
    if (id === 'claude') {
      inner.append(irow('Context 視窗大小', sel([['200000', '200k'], ['1000000', '1M']], String(S.settings.contextWindow), (v) => save({ contextWindow: Number(v) })), '只影響 context 用量百分比的分母，不會限制 claude 的上下文，也不會讓它提早壓縮。App 開的對話一律優先用 claude 回報的上限（例如 1M），這個值只在偵測不到時才會用到。'));
      inner.append(irow('自動壓縮時機', sel(COMPACT_OPTS, String(cfg.autoCompactAt ?? 0), (v) => save({ agents: { [id]: { autoCompactAt: Number(v) } } })), '上下文用到約這麼多 token 時 claude 就自動 /compact，避免長對話每次呼叫都重讀幾十萬 token。對之後開啟或接續的分頁生效（已開著的分頁要關掉重開）；「關閉」＝照 claude 自己的設定（1M 模型約到 97 萬才壓縮）。只作用在 App 內建終端開的 claude。'));
      inner.append(irow('偵測 context 上限', chk(cfg.ctxRelay !== false, (v) => save({ agents: { [id]: { ctxRelay: v } } })), 'App 開的 claude 用狀態列轉接記下 claude 回報的 context 上限（資訊欄 context 用量百分比的分母），每次更新狀態列會多跑一次 node。關閉後改用上面的「Context 視窗大小」（用量超過時推測為 1M），你自己的 statusline 照常。對之後開啟或接續的分頁生效。'));
      if (a?.caps?.lifecycle?.archive) inner.append(irow('/clear 後自動歸檔舊對話', chk(S.settings.archiveAfterClear, (v) => save({ archiveAfterClear: v })), 'claude 的 /clear 會開新對話並保留舊的；開啟時舊對話會移到「已歸檔」（可還原）。'));
      inner.append(irow('顯示在選單的模型', shownPicker(id), '右上模型選單、新對話框與這頁的 claude 模型下拉只列勾選的。預設只顯示 alias（自動指向最新版）；勾選的固定版本收在選單的「其他版本」。目前對話正在用的模型不管有沒有勾都會顯示。'));
      inner.append(irow('模型清單', h('button', { on: { click: async () => { await loadModels(true); toast('已重新向 claude 取得模型清單'); drawCard(id); } } }, withIcon('refresh-cw', '重新取得')), '清單來自本機 claude（與 /model 選單同源）。'));
    }
    const authRow = row.enabled && row.installed !== false ? authAdvancedRow(id, acctCtx(id, label)) : null; // 已選定登入方式才有「不指定」（R17）
    if (authRow) inner.append(authRow);
    inner.append(irow('指令與版本', [h('span', v.line), recheckBtn()], d?.result?.checkedAt ? `檢查時間 ${new Date(d.result.checkedAt).toLocaleString()}。版本只在啟動 App、打開開關與按「重新檢查」時查。` : '版本只在啟動 App、打開開關與按「重新檢查」時查。'));
    if (v.picker && !v.picker.urgent) inner.append(picker());
    if (id !== 'claude' && a?.caps?.model) {
      inner.append(irow('自訂對話模型', freeModel(cfg.model, `${label} 的對話模型名稱`, async (v) => { await save({ agents: { [id]: { model: v } } }); drawCard(id); }), '開新對話時帶的模型名稱；空白＝用 CLI 自己的預設。'));
    }
    if (a?.runner) inner.append(irow('背景工作的快速模型', fastModel(id, cfg), '自動命名、補關鍵字這類短工作用的模型（D23）；一般的背景工作模型在頁尾「背景工作」。'));
    if (v.customBin) {
      const bin = h('input', { type: 'text', value: v.customBin.value, placeholder: `空白＝PATH 上第一支 ${id}`, spellcheck: false, disabled: remote, 'aria-label': `${label} 的指令路徑`, style: { flex: 1, minWidth: '220px' } });
      bin.onchange = async () => {
        const p = bin.value.trim();
        if (p && !/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(p)) return toast('請填完整路徑（絕對路徑）', { err: true });
        await save({ agents: { [id]: { bin: p || null } } }); await recheck(id);
      };
      inner.append(irow('指令路徑', bin, remote ? '只能在這台電腦上設定。' : `選用：通常不必填，工作台會自動找。環境變數 CC_${id.toUpperCase()}_BIN 優先於這裡。`));
    }
    adv.append(h('summary', '進階'), inner);
    box.append(adv);
    return box;
  }

  // 「顯示在選單的模型」（#127）：清單＝本機 claude 回報的那份（過時與否以它為準）；「新」＝之前表態過、清單新冒出的；
  // 「已不在清單」＝勾過但 claude 已不再列（設定值保留、選單不列）。改一項就把整份現況寫回（之後都算表過態）
  function shownPicker(id) {
    const shown = S.settings.modelShown ?? null;
    // 重畫整列後把焦點放回同一個勾選框（用鍵盤逐項勾時不必從頭 Tab）
    const put = async (v, focusVal) => {
      await save({ modelShown: v }); drawCard(id);
      if (focusVal != null) [...(cards.get(id)?.querySelectorAll('.ag-ms input') || [])].find((i) => i.dataset.v === focusVal)?.focus();
    };
    const items = shownRows(S.models, shown).map((r) => h('label.ag-ms', { title: r.value },
      h('input', { type: 'checkbox', checked: r.checked, dataset: { v: r.value }, on: { change: (e) => put(toggleShown(S.models, shown, r.value, e.target.checked), r.value) } }),
      h('span', r.name), r.isNew ? h('span.tag.accent', '新') : null, r.gone ? h('span.tag', '已不在清單') : null));
    const reset = h('button', { disabled: shown === null, on: { click: () => put(null) } }, withIcon('rotate-ccw', '回到預設（只顯示 alias）'));
    return h('div.ag-ms-list', ...items, reset);
  }

  // 背景工作的快速模型：claude 用模型清單，其他自由輸入（'default'＝CLI 預設）
  function fastModel(id, cfg) {
    const put = (v) => save({ agents: { [id]: { fastModel: v } } });
    return id === 'claude' ? sel(claudeModelOpts(cfg.fastModel), cfg.fastModel, put) : freeModel(cfg.fastModel, `${agentLabel(info, id)} 背景工作的快速模型`, put);
  }

  // ── 新對話預設（啟用 ≥ 2 才出現）與背景工作段 ──
  const tail = [];
  if (showNewConvDefault(info, S.settings)) {
    const on = enabledAgents(info, S.settings);
    tail.push(h('section.ag-sect', h('div.ag-line', h('span.ag-k', '新對話預設', infoTip('新對話框預設選這個 agent。', '新對話預設的說明')),
      sel(on.map((id) => [id, agentLabel(info, id)]), newConvAgent(info, S.settings), (v) => save({ defaultAgent: v })))));
  }
  const bg = bgViewOf(info, S.settings);
  let bgAdv = null;
  const bgLine = h('div.ag-line', h('span.ag-k', '執行'), bg.select ? sel(bg.options, bg.cur, async (v) => { await save({ backgroundAgent: v }); redraw(true); }) : h('span', { class: bg.options.length ? '' : 'dim' }, bg.text));
  if (bg.model === 'list') {
    bgLine.append(h('span.ag-k', '模型'), sel(claudeModelOpts(S.settings.agents.claude.toolModel), S.settings.agents.claude.toolModel, (v) => save({ agents: { claude: { toolModel: v } } })));
  } else if (bg.model === 'free') {
    const id = bg.cur, cur = S.settings.agents[id].toolModel;
    bgLine.append(h('span.ag-k', '模型'), h('span', cur && cur !== 'default' ? cur : 'CLI 預設'));
    const i = freeModel(cur, `${agentLabel(info, id)} 背景工作的模型`, async (v) => { await save({ agents: { [id]: { toolModel: v } } }); redraw(true); });
    bgAdv = h('details.ag-adv', h('summary', '進階'), h('div.ag-adv-b', irow('背景工作的模型', i, `${agentLabel(info, id)} 跑背景工作用的模型名稱；空白＝CLI 預設。`)));
  }
  tail.push(h('section.ag-sect', { dataset: { part: 'background' } },
    h('h3.ag-h', '背景工作', infoTip('AI 命名、萃取知識、整理 commit、AI 配色等在背景執行的工作，用哪個 agent 跑。', '背景工作的說明')),
    bgLine, ...bg.gaps.map((g) => h('div.ag-gap', g)),
    irow('新對話自動 AI 命名', chk(S.settings.autoTitle !== false, (v) => save({ autoTitle: v })), '新對話第一回合結束後，在背景叫 AI 取一次標題（會花少量 token；claude 自己會取名，所以只對 codex 這類沒有原生改名的 agent 生效）。關閉後仍可在對話右鍵手動 AI 命名。'),
    bgAdv));

  b.append(h('section.ag-sect', h('h3.ag-h', '使用哪些 Agent', infoTip('每個分頁跑一個 agent，開了之後不換。至少要啟用一個；啟用兩個以上時，新對話框可以選要開哪一個。', '使用哪些 Agent 的說明')), listEl), ...tail);
  closeTips();
  // 先把 S.models 補成內建清單（同步），真的清單回來前下拉也有選項；回來後重畫 claude 那一列（勾選清單與模型下拉換成真的清單）
  if (claudeOn()) { const before = S.models; loadModels().then(() => { if (S.models !== before && cards.get('claude')?.isConnected) refreshCard('claude'); }).catch(() => {}); }
  drawAll();
  if (focusId) {
    const part = focus?.focus === 'account' ? 'account' : 'model'; // 剛打開開關（openNext）沒有 focus：捲到那一列的模型那塊
    requestAnimationFrame(() => (cards.get(focusId)?.querySelector(`[data-part="${part}"]`) || cards.get(focusId))?.scrollIntoView({ block: 'start' }));
  }
  // 非同步：偵測（GET，不執行沒啟用的 agent 的指令）、帳號（claude 啟用才查；codex／gemini 啟用中且偵測過關才查，#122）
  if (claudeOn()) loadAccount('claude');
  await Promise.all(info.list.map(async (x) => {
    const r = await api.get('/api/agents/detect?id=' + encodeURIComponent(x.id), { agent: x.id });
    if (r.ok) { status[x.id] = { ...status[x.id], detect: r }; refreshCard(x.id); }
    if (r.ok) loadModelsFor(x.id, r);
    if (r.ok && x.id !== 'claude' && r.result?.ok) await loadAccount(x.id);
  }));
}
