// modelsel-map.js — claude 模型選單的純邏輯（不碰 DOM，node 測試直接載入）：
// #127 分層（alias 在上、固定 ID 收進「其他版本」）＋設定 modelShown 決定顯示哪些；#128 對不到清單時一行不可選的標示；
// #129 右上模型選單只給 /model 收參數的 agent（claude、codex；codex 用自己的清單，agentModelMenu）。過時與否一律以 CLI 回報的清單為準，這裡不維護任何模型名單。
// models＝S.models（core/claude.js 的 fetchModels：{ value, resolved, name, desc }）；
// shown＝settings.modelShown：null＝預設（只顯示 alias）；{ ID: boolean }＝使用者表態過的，沒列到的照預設規則。

const DEFAULT_NAME = 'CLI 預設';

/** alias（default／opus／sonnet…，自動指向最新版）＝value 不含版號（`[1m]` 不算） */
export const isAlias = (m) => !/\d/.test(String(m?.value || '').replace(/\[1m\]$/i, ''));
/** 這個模型要不要出現在選單 */
export const isShown = (m, shown) => (shown && Object.hasOwn(shown, m.value) ? shown[m.value] === true : isAlias(m));
const label = (m) => ({ ...m, name: m.value === 'default' ? DEFAULT_NAME : m.name || m.value });

/** 目前對話的模型對到清單的哪一項：value 相同，或 jsonl 記的解析後 ID 以某個 resolved 開頭（`[1m]` 不算） */
export function findCurrent(models, cur) {
  const c = String(cur || '');
  return models.find((m) => m.value === c) || models.find((m) => m.value !== 'default' && m.resolved && c.startsWith(String(m.resolved).replace(/\[1m\]$/i, ''))) || null;
}

/**
 * 右上模型選單（與手機頂列的第二層選單同一份）。
 * @returns {{ top: object[], other: object[], missing: { value, name, disabled: true }|null, selected: string }}
 * top＝alias、other＝固定 ID（畫成 optgroup「其他版本」）；目前對話的那一項不管有沒有勾都列（#127.4）；
 * 對不到清單＝missing（不可選、只表示現況，#128）
 */
export function modelMenu({ models = [], shown = null, cur = 'default', fallback = false } = {}) {
  const pick = findCurrent(models, cur);
  const vis = models.filter((m) => m === pick || isShown(m, shown)).map(label);
  // fallback＝清單還是內建後備（claude 還沒回、或查詢失敗）：對不到不代表不在清單，照改動前把目前的值當一般選項列在最後
  const plain = !pick && fallback ? [{ value: String(cur), name: String(cur) }] : [];
  return {
    top: [...vis.filter(isAlias), ...plain],
    other: vis.filter((m) => !isAlias(m)),
    missing: pick || fallback ? null : { value: String(cur), name: `目前：${cur}（不在清單）`, disabled: true },
    selected: pick ? pick.value : String(cur),
  };
}

/** 新對話框與設定的 claude 模型下拉：只留要顯示的，keep（目前設定值）一律留著；順序不變 */
export const filterShown = (models, shown, keep) => models.filter((m) => m.value === keep || isShown(m, shown));

/**
 * 設定的勾選清單：清單上每一項＋勾過但清單已沒有的（gone，設定值保留不刪、選單不列）。
 * isNew＝已經表態過（shown 不是 null）卻沒列到的 ID（CLI 新冒出的）；勾不勾照預設規則（新的固定 ID 不勾）
 */
export function shownRows(models, shown) {
  const rows = models.map((m) => ({ value: m.value, name: label(m).name, alias: isAlias(m), checked: isShown(m, shown), isNew: !!shown && !Object.hasOwn(shown, m.value) }));
  const gone = Object.entries(shown || {}).filter(([v, on]) => on === true && !models.some((m) => m.value === v)).map(([v]) => ({ value: v, name: v, alias: false, checked: true, gone: true }));
  return [...rows, ...gone];
}

/** 勾／取消一項 → 新的 modelShown：清單上每一項寫成現況（之後都算表過態），清單外的值保留 */
export function toggleShown(models, shown, value, on) {
  const out = { ...(shown || {}) };
  for (const m of models) out[m.value] = isShown(m, shown);
  out[value] = !!on;
  return out;
}

/**
 * 右上模型選單給哪些 agent 的分頁（#129）：要能用 `/model <ID>` 一行切換，選單才送得出去。缺 agent＝claude（LEGACY_AGENT）。
 * claude：/model 收參數。codex：0.171 實測 `/model <slug>` 直接換（只限這個 session，不寫 config.toml；不認得的回「is unavailable」），
 * 清單是 codex 自己的（S.agentModels.codex，agentModelMenu）。gemini：/model 只開互動選單、沒有清單來源（D10），不顯示。
 */
export const MODEL_MENU_AGENTS = Object.freeze(['claude', 'codex']);
export const modelMenuOn = (agent) => MODEL_MENU_AGENTS.includes(agent || 'claude');

/**
 * claude 以外的右上模型選單（目前只有 codex）：models＝S.agentModels[id]（{ value, name, desc }），形狀同 modelMenu 的回傳。
 * 全部列在 top、沒有分層；'default' 不列（codex 的 /model 不認 default）。
 * 目前的值：對到清單就選它；'default'／空（新分頁還沒有紀錄）＝一行不可選的「CLI 預設」；
 * 清單還沒回來（空）＝把目前的值當一般選項；清單有但對不到＝一行不可選的「目前：X（不在清單）」（#128）。
 */
export function agentModelMenu({ models = [], cur = 'default' } = {}) {
  const list = (Array.isArray(models) ? models : []).filter((m) => m && typeof m.value === 'string' && m.value && m.value !== 'default')
    .map((m) => ({ ...m, name: m.name || m.value }));
  const c = String(cur || 'default');
  const pick = list.find((m) => m.value === c) || null;
  if (pick) return { top: list, other: [], missing: null, selected: pick.value };
  if (c === 'default') return { top: list, other: [], missing: { value: 'default', name: 'CLI 預設', disabled: true }, selected: 'default' };
  if (!list.length) return { top: [{ value: c, name: c }], other: [], missing: null, selected: c };
  return { top: list, other: [], missing: { value: c, name: `目前：${c}（不在清單）`, disabled: true }, selected: c };
}
