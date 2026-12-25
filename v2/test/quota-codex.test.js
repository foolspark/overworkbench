// 用量額度的 codex 版：讀 rollout 的 token_count.rate_limits（唯讀、不碰憑證與網路）。
// 解析（純邏輯）、store.rateLimits 找檔、createQuota.getCodex 的閘門與狀態、以及經真 server 以 x-cc-agent: codex 取得。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-quota-codex-'));
const CODEX_HOME = path.join(ROOT, 'codex-home');
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.CODEX_HOME = CODEX_HOME;
fs.mkdirSync(path.join(process.env.CC_HOME, 'cc-client'), { recursive: true });
after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

const { parseCodexLimits } = await import('../core/quota-map.js');
const { createQuota } = await import('../core/quota.js');
const { lastRateLimits } = await import('../core/agents/codex/rollout.js');
const codex = (await import('../core/agents/index.js')).get('codex');

const NOW = Date.parse('2026-11-23T10:00:00Z');
const sec = (iso) => Math.floor(Date.parse(iso) / 1000);
const RL = { limit_id: 'codex', limit_name: null, plan_type: 'plus', primary: { used_percent: 33, window_minutes: 300, resets_at: sec('2026-11-23T13:00:00Z') }, secondary: { used_percent: 6, window_minutes: 10080, resets_at: sec('2026-11-28T10:00:00Z') }, credits: { has_credits: false } };
const tc = (rl, ts) => JSON.stringify({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits: rl } }) + '\n';
const day = path.join(CODEX_HOME, 'sessions', '2026', '11', '23');
fs.mkdirSync(day, { recursive: true });
const put = (name, text, mtime) => { const f = path.join(day, name); fs.writeFileSync(f, text); fs.utimesSync(f, mtime / 1000, mtime / 1000); return f; };
const ID1 = '01a203d2-c265-7a93-8f86-f7b7c26d817b', ID2 = '01a2041d-1780-7373-992e-7ac83dedbece';

test('parseCodexLimits：primary＝5 小時、secondary＝本週，百分比與重置時間照 rollout', () => {
  const d = parseCodexLimits({ limits: [RL], plan: 'plus' }, { now: NOW });
  assert.deepEqual(d.rows.map((r) => [r.label, r.percent, r.resetsAt]), [['5 小時', 33, '2026-11-23T13:00:00.000Z'], ['本週', 6, '2026-11-28T10:00:00.000Z']]);
  assert.equal(d.plan, 'plus'); assert.equal(d.extra, null); assert.equal(d.notice, null);
});
test('parseCodexLimits：已過重置時間的窗口不畫；全部都過了給 notice；不認得的窗口長度用天／小時', () => {
  const old = { ...RL, primary: { ...RL.primary, resets_at: sec('2026-11-23T09:00:00Z') } };
  assert.deepEqual(parseCodexLimits({ limits: [old] }, { now: NOW }).rows.map((r) => r.label), ['本週']);
  const all = { ...old, secondary: { ...RL.secondary, resets_at: sec('2026-11-23T09:30:00Z') } };
  const d = parseCodexLimits({ limits: [all] }, { now: NOW });
  assert.equal(d.rows.length, 0); assert.match(d.notice, /重置/);
  const odd = { limit_id: 'codex_spark', limit_name: 'Spark', primary: { used_percent: 10, window_minutes: 1440, resets_at: sec('2026-11-24T00:00:00Z') } };
  assert.equal(parseCodexLimits({ limits: [odd] }, { now: NOW }).rows[0].label, 'Spark 1 天');
});
test('parseCodexLimits：壞資料不丟錯', () => {
  for (const x of [null, {}, { limits: 5 }, { limits: [null, 3, { primary: { used_percent: 'x' } }] }]) assert.deepEqual(parseCodexLimits(x, { now: NOW }).rows, []);
});

test('lastRateLimits／store.rateLimits：每個 limit_id 取最後一筆；最新檔沒有就往前找；rate_limits:null 不算', async () => {
  const older = put(`rollout-2026-11-23T08-00-00-${ID1}.jsonl`, tc({ ...RL, primary: { ...RL.primary, used_percent: 10 } }, '2026-11-23T08:00:00Z') + tc(RL, '2026-11-23T08:30:00Z'), NOW - 3600e3);
  put(`rollout-2026-11-23T09-00-00-${ID2}.jsonl`, tc(null, '2026-11-23T09:00:00Z'), NOW - 600e3); // 最新但還沒有額度
  const r = await lastRateLimits(older);
  assert.equal(r.limits.length, 1); assert.equal(r.limits[0].primary.used_percent, 33); assert.equal(r.at, Date.parse('2026-11-23T08:30:00Z')); assert.equal(r.plan, 'plus');
  const s = await codex.store.rateLimits();
  assert.equal(s.limits[0].primary.used_percent, 33);
});

const se = (o = {}) => ({ plugins: { quota: true }, agents: { claude: { enabled: true }, codex: { enabled: true } }, ...o });
test('getCodex：沒開插件＝off；codex 沒啟用＝需要啟用；沒資料＝no-data；有資料＝ok（fetchedAt＝codex 回報時間）', async () => {
  const mk = (settings, limits) => createQuota({ getSettings: () => settings, codexLimits: limits, now: () => NOW });
  assert.equal((await mk(se({ plugins: {} }), async () => ({ limits: [RL] })).getCodex()).off, true);
  const off = await mk(se({ agents: { claude: { enabled: true }, codex: { enabled: false } } }), async () => ({ limits: [RL] })).getCodex();
  assert.equal(off.ok, false); assert.equal(off.unsupported, true);
  const none = await mk(se(), async () => null).getCodex();
  assert.equal(none.state, 'no-data'); assert.equal(none.data, null);
  const thrown = await mk(se(), async () => { throw new Error('boom'); }).getCodex();
  assert.equal(thrown.state, 'no-data');
  const ok = await mk(se(), async () => ({ limits: [RL], plan: 'plus', at: NOW - 120e3 })).getCodex();
  assert.equal(ok.state, 'ok'); assert.equal(ok.fetchedAt, NOW - 120e3); assert.equal(ok.data.rows.length, 2);
});

test('經真 server：x-cc-agent: codex 回 codex 的額度，沒帶或 claude 走 claude 的路（沒憑證＝no-credentials）', async () => {
  // 真的時鐘：重置時間用遠未來，免得測試跑在不同日子時窗口被判過期
  const far = { ...RL, primary: { ...RL.primary, resets_at: sec('2099-01-01T00:00:00Z') }, secondary: { ...RL.secondary, resets_at: sec('2099-01-08T00:00:00Z') } };
  put(`rollout-2026-11-23T11-00-00-${'01a20500-0000-7000-8000-000000000000'}.jsonl`, tc(far, '2026-11-23T11:00:00Z'), Date.now());
  fs.writeFileSync(path.join(process.env.CC_HOME, 'cc-client', 'v2-settings.json'), JSON.stringify({ plugins: { quota: true }, agents: { claude: { enabled: true }, codex: { enabled: true } } }));
  const { start } = await import('../server/index.js');
  const srv = await start({ port: 0, ptySpawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
  try {
    const base = srv.url.replace(/\/$/, '');
    const get = (agent) => fetch(base + '/api/quota', { headers: { 'x-cc-token': srv.token, ...(agent ? { 'x-cc-agent': agent } : {}) } }).then((r) => r.json());
    const c = await get('codex');
    assert.equal(c.ok, true); assert.equal(c.state, 'ok'); assert.equal(c.data.rows[0].label, '5 小時');
    assert.doesNotMatch(JSON.stringify(c), /token|Bearer/i);
    const cl = await get('claude');
    assert.notEqual(cl.data?.rows?.[0]?.label, '5 小時'); assert.notEqual(cl.state, 'ok');
    const g = await fetch(base + '/api/quota', { headers: { 'x-cc-token': srv.token, 'x-cc-agent': 'gemini' } }).then((r) => r.json());
    assert.equal(g.unsupported, true);
  } finally { await srv.shutdown?.(); }
});
