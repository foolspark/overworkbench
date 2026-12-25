// 用量額度插件（#57）：回應解析（各種訂閱方案的形狀）、憑證解析與過期判定、預估用完時間、遮 token。
// 純邏輯直接載入，不碰真的 Keychain、不打真的 api.anthropic.com。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as qm from '../core/quota-map.js';

const NOW = Date.parse('2026-11-14T12:00:00Z');
// Max 帳號 2026-11-14 實測的形狀（數字照 issue：本週 36%、Fable 46%、上限 50%；five_hour 為 null）。
// weekly_scoped_shares 的形狀沒有樣本，這裡是假設（見 docs/AI/quota.md）
const MAX = {
  five_hour: null,
  seven_day: { utilization: 36, resets_at: '2026-11-18T03:00:00Z' },
  limits: [
    { kind: 'weekly_all', group: 'weekly', percent: 36, resets_at: '2026-11-18T03:00:00Z', scope: null, severity: 'normal', is_active: true },
    { kind: 'weekly_scoped', group: 'weekly', percent: 46, resets_at: '2026-11-18T03:00:00Z', scope: { model: { display_name: 'Fable' } }, severity: 'warning', is_active: false },
  ],
  weekly_scoped_shares: [{ scope: { model: { display_name: 'Fable' } }, allowance_percent_of_weekly: 50 }],
  extra_usage: null, spend: null, seven_day_breakdown: null,
};

test('parseUsage：Max 現況——limits[] 有幾筆畫幾列，weekly_all＝本週、weekly_scoped＝模型名稱並附上限', () => {
  const v = qm.parseUsage(MAX, { plan: 'max' });
  assert.equal(v.plan, 'max');
  assert.deepEqual(v.rows.map((r) => [r.label, r.percent, r.resetsAt, r.severity]), [
    ['本週', 36, '2026-11-18T03:00:00.000Z', 'normal'],
    ['Fable', 46, '2026-11-18T03:00:00.000Z', 'warning'],
  ]);
  assert.equal(v.rows[0].share, null);
  assert.equal(v.rows[1].share, 50, 'Up to 50% of your weekly limit');
  assert.equal(v.extra, null); assert.equal(v.spend, null); assert.equal(v.breakdown, null); assert.equal(v.notice, null);
});

test('parseUsage：limits 缺席時退回 five_hour／seven_day；null 的那個不畫', () => {
  const v = qm.parseUsage({ five_hour: { utilization: 12.5, resets_at: '2026-11-14T15:00:00Z' }, seven_day: null }, { plan: 'pro' });
  assert.deepEqual(v.rows.map((r) => [r.kind, r.label, r.percent, r.resetsAt]), [['five_hour', '5 小時', 12.5, '2026-11-14T15:00:00.000Z']]);
  const both = qm.parseUsage({ limits: null, five_hour: { utilization: 3, resets_at: null }, seven_day: { utilization: 20, resets_at: '2026-11-18T03:00:00Z' } });
  assert.deepEqual(both.rows.map((r) => [r.label, r.percent, r.resetsAt]), [['5 小時', 3, null], ['本週', 20, '2026-11-18T03:00:00.000Z']]);
});

test('parseUsage：limits 是空陣列＝伺服器說沒有額度，不退回舊欄位；不認識的 kind 顯示原字串；看不懂的列略過', () => {
  assert.deepEqual(qm.parseUsage({ limits: [], seven_day: { utilization: 20 } }).rows, []);
  const v = qm.parseUsage({ limits: [{ kind: 'monthly_magic', percent: 7 }, { kind: 'weekly_all', percent: 'x' }, null, 'bad', { kind: 'weekly_scoped', percent: 150, scope: { surface: { display_name: 'Cowork' } } }] });
  assert.deepEqual(v.rows.map((r) => [r.label, r.percent]), [['monthly_magic', 7], ['Cowork', 100]]);
  for (const bad of [null, undefined, 'x', 42, []]) assert.deepEqual(qm.parseUsage(bad).rows, [], JSON.stringify(bad));
});

test('parseUsage：extra_usage 啟用才畫（金額是 minor units）；null／is_enabled:false／enabled:false 整塊不畫', () => {
  const on = qm.parseUsage({ ...MAX, extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1234, utilization: 24.68, currency: 'usd' } });
  assert.deepEqual(on.extra, { used: 12.34, limit: 50, currency: 'USD', percent: 24.68 });
  for (const ex of [null, { is_enabled: false, monthly_limit: 5000, used_credits: 0, utilization: 0 }, { enabled: false, monthly_limit: 5000, used_credits: 1, utilization: 1 }, 'x'])
    assert.equal(qm.parseUsage({ ...MAX, extra_usage: ex }).extra, null, JSON.stringify(ex));
  // 沒有上限（monthly_limit:null）：只畫已用，不畫進度條
  assert.deepEqual(qm.parseUsage({ extra_usage: { is_enabled: true, monthly_limit: null, used_credits: 250, utilization: null } }).extra, { used: 2.5, limit: null, currency: 'USD', percent: null });
});

test('parseUsage：spend、seven_day_breakdown 有資料才畫（形狀沒有樣本，寬鬆解析）；看不懂就整塊不畫', () => {
  const v = qm.parseUsage({ ...MAX, spend: { enabled: true, used_credits: 800, monthly_limit: 2000, utilization: 40, currency: 'USD' },
    seven_day_breakdown: { claude_code: 70, chats: 25, cowork: 5 } });
  assert.deepEqual(v.spend, { used: 8, limit: 20, currency: 'USD', percent: 40 });
  assert.deepEqual(v.breakdown, [{ label: 'Claude Code', percent: 70 }, { label: 'Chats', percent: 25 }, { label: 'Cowork', percent: 5 }]);
  const arr = qm.parseUsage({ seven_day_breakdown: [{ surface: 'claude_code', percent: 60 }, { label: 'Chats', percent: 40 }, { nope: 1 }] });
  assert.deepEqual(arr.breakdown, [{ label: 'Claude Code', percent: 60 }, { label: 'Chats', percent: 40 }]);
  for (const x of [{ spend: { enabled: false, used_credits: 1, monthly_limit: 2 } }, { spend: { is_enabled: false } }, { spend: {} }, { seven_day_breakdown: { enabled: false } }, { seven_day_breakdown: [] }, { seven_day_breakdown: 'x' }]) {
    const p = qm.parseUsage(x);
    assert.equal(p.spend, null, JSON.stringify(x)); assert.equal(p.breakdown, null, JSON.stringify(x));
  }
});

test('parseUsage：locked_reason／disabled_reason 有值時顯示原因', () => {
  assert.equal(qm.parseUsage({ ...MAX, locked_reason: 'Your organization has paused usage' }).notice, 'Your organization has paused usage');
  assert.equal(qm.parseUsage({ limits: [], disabled_reason: { message: 'Usage is disabled for this plan' } }).notice, 'Usage is disabled for this plan');
  assert.equal(qm.parseUsage({ limits: [], locked_reason: '', disabled_reason: null }).notice, null);
});

test('parseCreds：只取 claudeAiOauth 的 accessToken、expiresAt、subscriptionType；refreshToken 不帶出來', () => {
  const text = JSON.stringify({ claudeAiOauth: { accessToken: 'sk-ant-oat01-AAAA', refreshToken: 'sk-ant-ort01-BBBB', expiresAt: NOW + 3600e3, scopes: ['user:inference'], subscriptionType: 'max' } });
  const c = qm.parseCreds(text);
  assert.deepEqual(c, { ok: true, token: 'sk-ant-oat01-AAAA', expiresAt: NOW + 3600e3, plan: 'max' });
  assert.ok(!JSON.stringify(c).includes('BBBB'));
  assert.deepEqual(qm.parseCreds(''), { ok: false, reason: 'none' });
  assert.deepEqual(qm.parseCreds('   \n'), { ok: false, reason: 'none' });
  assert.deepEqual(qm.parseCreds(JSON.stringify({ primaryApiKey: 'sk-ant-api03-x' })), { ok: false, reason: 'not-subscription' });
  assert.deepEqual(qm.parseCreds(JSON.stringify({ claudeAiOauth: { accessToken: '' } })), { ok: false, reason: 'not-subscription' });
  // 解析失敗的訊息不可帶出原文（V8 的 JSON.parse 錯誤會引用輸入）
  const bad = qm.parseCreds('{"claudeAiOauth":{"accessToken":"sk-ant-oat01-SECRET"');
  assert.deepEqual(bad, { ok: false, reason: 'unreadable' });
});

test('tokenExpired：expiresAt 在一分鐘內或已過＝過期；沒有 expiresAt 當作沒過期（交給 401 判斷）', () => {
  assert.equal(qm.tokenExpired(NOW - 1, NOW), true);
  assert.equal(qm.tokenExpired(NOW + 30e3, NOW), true);
  assert.equal(qm.tokenExpired(NOW + 3600e3, NOW), false);
  assert.equal(qm.tokenExpired(null, NOW), false);
});

test('exhaustAt：依目前速度推估用完時間；重置前用不完、資料不足、窗口長度未知都回 null', () => {
  // 本週窗口 7 天、重置在 4 天後 → 已過 3 天用了 36% → 每天 12% → 再 64/12 天 ≈ 5.33 天，晚於重置 → null
  const reset = NOW + 4 * 86400e3;
  assert.equal(qm.exhaustAt({ group: 'weekly', kind: 'weekly_all', percent: 36, resetsAt: new Date(reset).toISOString() }, NOW), null);
  // 已過 3 天用了 60% → 每天 20% → 再 2 天用完，早於重置
  assert.equal(qm.exhaustAt({ group: 'weekly', kind: 'weekly_all', percent: 60, resetsAt: new Date(reset).toISOString() }, NOW), NOW + 2 * 86400e3);
  // 5 小時窗口：已過 2.5 小時用了 80% → 每小時 32% → 再 0.625 小時
  const r5 = NOW + 2.5 * 3600e3;
  assert.equal(qm.exhaustAt({ kind: 'five_hour', percent: 80, resetsAt: new Date(r5).toISOString() }, NOW), NOW + 0.625 * 3600e3);
  for (const row of [
    { group: 'weekly', percent: 0, resetsAt: new Date(reset).toISOString() },           // 沒用過
    { group: 'weekly', percent: 100, resetsAt: new Date(reset).toISOString() },         // 已用完
    { group: 'weekly', percent: 50, resetsAt: null },                                   // 沒有重置時間
    { group: 'monthly', kind: 'magic', percent: 50, resetsAt: new Date(reset).toISOString() }, // 窗口長度未知
    { group: 'weekly', percent: 5, resetsAt: new Date(NOW + 6.9 * 86400e3).toISOString() }, // 窗口剛開始（不到一成）
  ]) assert.equal(qm.exhaustAt(row, NOW), null, JSON.stringify(row));
});

test('scrubRaw：複製原始回應時遮掉 token——已知的 token 字串、sk-ant- 開頭的字串、名稱像憑證的欄位', () => {
  const raw = { limits: [{ kind: 'weekly_all', percent: 1, note: 'Bearer sk-ant-oat01-LEAK' }], echo: 'x sk-ant-oat01-MINE y', access_token: 'abc', nested: { Authorization: 'Bearer zzz', refreshToken: 'r' } };
  const s = qm.scrubRaw(raw, ['sk-ant-oat01-MINE']);
  for (const leak of ['LEAK', 'MINE', 'abc', 'zzz', '"r"']) assert.ok(!s.includes(leak), leak);
  assert.ok(s.includes('weekly_all'));
  assert.deepEqual(JSON.parse(s).limits[0].kind, 'weekly_all');
  assert.equal(qm.scrubRaw(undefined, []), 'null');
});

test('parseUsage 帶 now：每列附上預估用完時間（用不完／資料不足是 null）', () => {
  const reset = new Date(NOW + 4 * 86400e3).toISOString();
  const v = qm.parseUsage({ limits: [{ kind: 'weekly_all', group: 'weekly', percent: 60, resets_at: reset }, { kind: 'weekly_scoped', group: 'weekly', percent: 10, resets_at: reset, scope: { model: { display_name: 'Fable' } } }] }, { now: NOW });
  assert.deepEqual(v.rows.map((r) => r.eta), [NOW + 2 * 86400e3, null]);
  assert.equal(qm.parseUsage(MAX).rows[0].eta, null, '沒給 now 不估');
});
