// 右上模型選單（#127 分層＋顯示哪些模型、#128 對不到清單時不可選的標示、#129 右上選單給哪些 agent、codex 用自己的清單）的純邏輯
// v2/web/js/modelsel-map.js，以及設定 modelShown 的正規化。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const M = await import('../web/js/modelsel-map.js');
const { normalizeSettings } = await import('../core/settings.js');

// 實際 claude 回報的形狀（2026-11-22 本機 fetchModels 的節錄）
const MODELS = [
  { value: 'default', resolved: 'claude-opus-5-5', name: 'Default (recommended)', desc: 'd' },
  { value: 'opus', resolved: 'claude-opus-5-5', name: 'Opus 5.5' },
  { value: 'sonnet', resolved: 'claude-sonnet-5-5', name: 'Sonnet 5.5' },
  { value: 'opus[1m]', resolved: 'claude-opus-5-5[1m]', name: 'Opus 5.5 (1M)' },
  { value: 'claude-opus-5', resolved: 'claude-opus-5', name: 'Opus 5' },
  { value: 'claude-haiku-4-5-20251001', resolved: 'claude-haiku-4-5-20251001', name: 'Haiku 4.5' },
];
const vals = (xs) => xs.map((x) => x.value);

test('isAlias：value 不含版號（忽略 [1m]）＝alias；固定 ID 帶版號', () => {
  assert.deepEqual(MODELS.filter(M.isAlias).map((m) => m.value), ['default', 'opus', 'sonnet', 'opus[1m]']);
});

test('modelMenu（#127）：預設（shown＝null）只列 alias，固定 ID 不列；default 顯示成「CLI 預設」', () => {
  const r = M.modelMenu({ models: MODELS, shown: null, cur: 'opus' });
  assert.deepEqual(vals(r.top), ['default', 'opus', 'sonnet', 'opus[1m]']);
  assert.equal(r.top[0].name, 'CLI 預設');
  assert.deepEqual(r.other, []); assert.equal(r.missing, null); assert.equal(r.selected, 'opus');
});

test('modelMenu（#127）：勾過的固定 ID 收在「其他版本」；取消勾的 alias 不列', () => {
  const r = M.modelMenu({ models: MODELS, shown: { 'claude-opus-5': true, sonnet: false }, cur: 'opus' });
  assert.deepEqual(vals(r.top), ['default', 'opus', 'opus[1m]']);
  assert.deepEqual(vals(r.other), ['claude-opus-5']);
});

test('modelMenu（#127.4）：目前對話用的模型沒勾也要列出並選中', () => {
  const r = M.modelMenu({ models: MODELS, shown: null, cur: 'claude-haiku-4-5-20251001' });
  assert.deepEqual(vals(r.other), ['claude-haiku-4-5-20251001']); assert.equal(r.selected, 'claude-haiku-4-5-20251001');
  // jsonl 記的是解析後的 ID（cur 對不到 value）：沿用 resolved 前綴比對
  const r2 = M.modelMenu({ models: MODELS, shown: { sonnet: false }, cur: 'claude-sonnet-5-5-20261101' });
  assert.equal(r2.selected, 'sonnet'); assert.ok(vals(r2.top).includes('sonnet')); assert.equal(r2.missing, null);
});

test('modelMenu（#128）：對不到清單＝一行不可選的「目前：X（不在清單）」並選中它', () => {
  const r = M.modelMenu({ models: MODELS, shown: null, cur: 'gpt-6.1-sol' });
  assert.deepEqual(r.missing, { value: 'gpt-6.1-sol', name: '目前：gpt-6.1-sol（不在清單）', disabled: true });
  assert.equal(r.selected, 'gpt-6.1-sol');
  assert.ok(!vals([...r.top, ...r.other]).includes('gpt-6.1-sol'), '不會變成可選的一項');
});

test('modelMenu：清單還是內建後備（fallback）時對不到不算「不在清單」，目前的值照改動前列成一般選項', () => {
  const FB = [{ value: 'default', resolved: 'default', name: 'CLI 預設' }, { value: 'opus', resolved: 'opus', name: 'Opus' }];
  const r = M.modelMenu({ models: FB, shown: null, cur: 'claude-opus-4-5-20251101', fallback: true });
  assert.equal(r.missing, null); assert.equal(r.selected, 'claude-opus-4-5-20251101');
  assert.deepEqual(r.top.at(-1), { value: 'claude-opus-4-5-20251101', name: 'claude-opus-4-5-20251101' });
});

test('filterShown：新對話框／設定下拉用——只留要顯示的，keep 那一項一律留著；順序不變', () => {
  assert.deepEqual(vals(M.filterShown(MODELS, null, 'claude-opus-5')), ['default', 'opus', 'sonnet', 'opus[1m]', 'claude-opus-5']);
  assert.deepEqual(vals(M.filterShown(MODELS, { opus: false }, 'default')), ['default', 'sonnet', 'opus[1m]']);
});

test('shownRows（設定的勾選清單）：勾選狀態、沒表態過的標「新」、勾過但清單已沒有的標「已不在清單」', () => {
  assert.ok(M.shownRows(MODELS, null).every((r) => !r.isNew && !r.gone), 'null（沒設定過）：不標新');
  const rows = M.shownRows(MODELS, { opus: true, sonnet: false, 'claude-opus-5': true, 'claude-gone-1': true, 'claude-off-2': false });
  const by = Object.fromEntries(rows.map((r) => [r.value, r]));
  assert.equal(by.opus.checked, true); assert.equal(by.sonnet.checked, false); assert.equal(by['claude-opus-5'].checked, true);
  assert.equal(by['claude-haiku-4-5-20251001'].isNew, true); assert.equal(by['claude-haiku-4-5-20251001'].checked, false, '新的固定 ID 預設不勾');
  assert.equal(by.default.isNew, true); assert.equal(by.default.checked, true, '新的 alias 照預設規則勾');
  assert.equal(by['claude-gone-1'].gone, true); assert.equal(by['claude-gone-1'].checked, true);
  assert.equal(by['claude-off-2'], undefined, '沒勾的已消失 ID 不列');
});

test('toggleShown：寫回清單上每一項的現況（之後都算表過態），清單外的值保留不刪', () => {
  assert.deepEqual(M.toggleShown(MODELS, null, 'claude-opus-5', true), {
    default: true, opus: true, sonnet: true, 'opus[1m]': true, 'claude-opus-5': true, 'claude-haiku-4-5-20251001': false,
  });
  const next = M.toggleShown(MODELS, { 'claude-gone-1': true, sonnet: false }, 'opus', false);
  assert.equal(next['claude-gone-1'], true); assert.equal(next.sonnet, false); assert.equal(next.opus, false);
});

test('modelMenuOn（#129）：claude 與 codex 分頁顯示右上模型選單（缺 agent＝claude），gemini 不顯示', () => {
  assert.equal(M.modelMenuOn('claude'), true); assert.equal(M.modelMenuOn(undefined), true);
  assert.equal(M.modelMenuOn('codex'), true); assert.equal(M.modelMenuOn('gemini'), false);
});

// codex 的清單形狀（core/agents/codex/models.js 的 parseCatalog）
const CODEX = [{ value: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', desc: 'a' }, { value: 'gpt-6.1-sol', name: '', desc: '' }];

test('agentModelMenu（#129）：codex 清單全列在 top、沒有「其他版本」；對到就選中', () => {
  const r = M.agentModelMenu({ models: CODEX, cur: 'gpt-6.1-sol' });
  assert.deepEqual(vals(r.top), ['gpt-6.2-sol', 'gpt-6.1-sol']); assert.deepEqual(r.other, []);
  assert.equal(r.top[1].name, 'gpt-6.1-sol', '沒有名稱用 ID'); assert.equal(r.missing, null); assert.equal(r.selected, 'gpt-6.1-sol');
});

test('agentModelMenu：不列 default（codex 的 /model 不認）；目前是 default＝一行不可選的「CLI 預設」', () => {
  const r = M.agentModelMenu({ models: [{ value: 'default', name: 'x' }, ...CODEX], cur: 'default' });
  assert.deepEqual(vals(r.top), ['gpt-6.2-sol', 'gpt-6.1-sol']);
  assert.deepEqual(r.missing, { value: 'default', name: 'CLI 預設', disabled: true }); assert.equal(r.selected, 'default');
  assert.equal(M.agentModelMenu({ models: CODEX, cur: '' }).selected, 'default');
});

test('agentModelMenu：對不到清單＝不可選的「不在清單」；清單還沒回來＝目前的值當一般選項', () => {
  const r = M.agentModelMenu({ models: CODEX, cur: 'gpt-5-old' });
  assert.deepEqual(r.missing, { value: 'gpt-5-old', name: '目前：gpt-5-old（不在清單）', disabled: true }); assert.equal(r.selected, 'gpt-5-old');
  const e = M.agentModelMenu({ models: undefined, cur: 'gpt-6.1-sol' });
  assert.deepEqual(e.top, [{ value: 'gpt-6.1-sol', name: 'gpt-6.1-sol' }]); assert.equal(e.missing, null);
});

test('normalizeSettings：modelShown 預設 null；只收 { 模型 ID: boolean }，其他丟掉', () => {
  assert.equal(normalizeSettings({}).modelShown, null);
  assert.equal(normalizeSettings({ modelShown: ['opus'] }).modelShown, null, '陣列不收');
  assert.equal(normalizeSettings({ modelShown: 'x' }).modelShown, null);
  assert.deepEqual(normalizeSettings({ modelShown: { opus: true, 'claude-opus-5': false, 'bad id': true, sonnet: 'yes', 'opus[1m]': true } }).modelShown,
    { opus: true, 'claude-opus-5': false, 'opus[1m]': true });
  // claude 可能回報 Bedrock／Vertex 風格的 ID（帶 ':'、'/'、很長）：照收，勾了才存得住
  const odd = 'us.anthropic.claude-opus-4-5-20251101-v1:0/' + 'x'.repeat(40);
  assert.deepEqual(normalizeSettings({ modelShown: { [odd]: true } }).modelShown, { [odd]: true });
  // 超過上限：先丟掉不合格的再取最後 300 項（新寫入的留著）
  const many = Object.fromEntries([...Array(310)].map((_, i) => [`m-${i}`, true]));
  const kept = Object.keys(normalizeSettings({ modelShown: { 'bad id': true, ...many } }).modelShown);
  assert.equal(kept.length, 300); assert.equal(kept.at(-1), 'm-309'); assert.equal(kept[0], 'm-10');
  assert.deepEqual(normalizeSettings({ modelShown: {} }).modelShown, {});
});
