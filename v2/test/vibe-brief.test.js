// node --test v2/test/vibe-brief.test.js — T-007 S6：需求簡報（vibe）用結構化輸出產出 brief；runner 沒給 data 時退回純文字、丟錯照舊回錯；
// 需要 schema 時的 runner 退路；假 claude 的［需求簡報］分支（FAKE_VIBE_BAD）與不認得的提示詞。
// 拋棄式 CC_HOME／HOME；假 agent 用 agents.register 註冊（不 spawn），claude 用 spec-fake-claude.js（node 執行，Windows 也能跑）。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-vibebrief-'));
const UH = path.join(ROOT, 'home'), CC = path.join(ROOT, 'cc');
for (const d of [UH, path.join(CC, 'cc-client')]) fs.mkdirSync(d, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CC;
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'no-such-claude.cjs'); // 純文字版不准落到 PATH 上真的 claude
process.env.FAKE_DELAY = '0';
const PLUGINS = { vibe: true, spec: true, grill: true };
fs.writeFileSync(path.join(CC, 'cc-client', 'v2-settings.json'), JSON.stringify({ version: 1, pluginBase: 'full', plugins: PLUGINS }));

const { BG_JOBS, pickRunner } = await import('../core/bgjobs.js');
const agents = await import('../core/agents/index.js');
const { normalizeSettings } = await import('../core/settings.js');
const { makeVibe, buildVibePrompt, VIBE_MAX } = await import('../core/vibe.js');
const { BRIEF } = await import('../core/brief.js');

let srv, base, H;
const post = async (p, body = {}) => (await fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(body) })).json();
before(async () => {
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
  base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { await srv?.shutdown(); fs.rmSync(ROOT, { recursive: true, force: true }); });

const opt = (k, t, rec = false) => ({ key: k, text: t, recommended: rec });
const OPEN = (q, resolveBy) => ({ id: 'O?', kind: '判斷', askWho: '自己', question: q, background: '', blocks: [], reversible: true, options: [opt('A', '是', true), opt('B', '否')], cost: '', default: '是', resolveBy });
const BRIEF_DATA = {
  schemaVersion: 1, goal: '使用者能匯出整年報表', background: '現在只能匯出單月', do: ['加整年選項'], dont: ['不改 csv 格式'], ac: ['整年匯出不逾時'],
  proof: ['整年匯出的截圖', '逾時測試的輸出'],
  open: [OPEN('現在的匯出 API 有沒有分頁？', 'lookup'), OPEN('單月匯出要多久？', 'lookup'), OPEN('整年要即時下載還是寄信？', 'human')],
};
// 測試註冊的假 agent：runner 由各測試換
let fakeRun = async () => ({ text: '' });
const calls = [];
const off = agents.register({ id: 'bgfake', label: '假 runner', caps: {}, launch() { throw new Error('不開分頁'); }, runner: { supports: { text: true, schema: 'native' }, run: async (o) => { calls.push(o); return fakeRun(o); } } });
after(() => off());
const useFake = async () => assert.equal((await post('/api/settings', { agents: { bgfake: { enabled: true } }, backgroundAgent: 'bgfake' })).ok, true);
const useClaude = async () => assert.equal((await post('/api/settings', { backgroundAgent: 'claude' })).ok, true);

test('AC7.1 vibe 產出 brief 與兩類待確認', async () => {
  const seen = [];
  const r = await makeVibe('我想要可以匯出整年的報表', { model: 'haiku' }, { runner: { supports: { text: true, schema: 'native' }, run: async (o) => { seen.push(o); return { text: '', data: BRIEF_DATA }; } } });
  assert.ok(seen[0].prompt.startsWith('［需求簡報］'), '提示詞開頭是［需求簡報］');
  assert.equal(seen[0].schema, BRIEF, '帶 BRIEF schema');
  assert.equal(r.brief.schemaVersion, 1);
  assert.deepEqual(r.brief.open.map((q) => q.ref), ['vibe:O1', 'vibe:O2', 'vibe:O3']);
  assert.deepEqual(r.brief.proof, BRIEF_DATA.proof);
  assert.match(r.text, /^## 目標/m);
  assert.match(r.text, /## 完成怎麼證明\n- 整年匯出的截圖/);
  const pend = r.text.split('## 待確認\n')[1];
  assert.ok(pend, '有待確認');
  const look = pend.indexOf('### 讀檔或實驗能回答'), human = pend.indexOf('### 要你決定');
  assert.ok(look >= 0 && human > look, '待確認分成兩小節');
  assert.ok(pend.slice(look, human).includes('現在的匯出 API 有沒有分頁？') && pend.slice(human).includes('整年要即時下載還是寄信？'));
  assert.ok(buildVibePrompt('x').startsWith('［需求簡報］'));
});

test('AC7.2（Windows 部分）vibe 宣告 schema、工具仍是 none', () => {
  assert.deepEqual(BG_JOBS.vibe.needs, ['text', 'schema']);
  assert.equal(BG_JOBS.vibe.tools, 'none');
});

test('AC7.3 runner 沒給 data 時退回純文字', async () => {
  await useFake();
  calls.length = 0;
  fakeRun = async () => ({ text: '```markdown\n## 目標\n- 匯出報表\n```' });
  const r = await post('/api/vibe', { text: '我想要可以匯出報表', model: 'haiku' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.text, '## 目標\n- 匯出報表', 'text 是原文（照舊去掉 code fence）');
  assert.equal(r.brief, null);
  assert.equal(calls.length, 1);
  await useClaude();
});

test('AC7.4 vibe 空白過長照舊且不存紀錄', async () => {
  const listAll = (d) => fs.readdirSync(d, { recursive: true }).sort();
  const before = listAll(CC);
  let n = 0;
  const runner = { supports: { text: true, schema: 'native' }, run: async () => { n++; return { text: '', data: BRIEF_DATA }; } };
  await assert.rejects(makeVibe('   ', {}, { runner }), /需求是空的/);
  await assert.rejects(makeVibe('x'.repeat(VIBE_MAX + 1), {}, { runner }), new RegExp(`需求太長（${VIBE_MAX + 1} 字，上限 ${VIBE_MAX}）`));
  assert.equal(n, 0, '不呼叫 runner');
  await makeVibe('我想要可以匯出報表', {}, { runner });
  assert.equal(n, 1);
  assert.deepEqual(listAll(CC), before, '整個過程不寫任何紀錄檔');
});

test('AC7.5 vibe 需要 schema 時的退路', () => {
  const run = async () => ({ text: '' });
  const TEXT = { id: 'bgtext', label: '純文字 runner', runner: { supports: { text: true }, run } };
  const SCH = { id: 'bgschema', label: '結構化 runner', runner: { supports: { text: true, schema: 'native' }, run } };
  const ads = [TEXT, SCH];
  const s = normalizeSettings({ agents: { claude: { enabled: false }, bgtext: { enabled: true }, bgschema: { enabled: true } }, backgroundAgent: 'bgtext' });
  const p = pickRunner('vibe', s, ads);
  assert.equal(p.agent, 'bgschema');
  assert.equal(p.note, '由 結構化 runner 執行（純文字 runner 不支援這項）');
  const none = normalizeSettings({ agents: { claude: { enabled: false }, bgtext: { enabled: true } }, backgroundAgent: 'bgtext' });
  assert.equal(pickRunner('vibe', none, [TEXT]), null, '沒有任何 runner 支援時回 unsupported');
});

test('AC7.6 結構化失敗照舊回錯', async () => {
  await useFake();
  calls.length = 0;
  fakeRun = async () => { throw new Error('claude 的回應不是預期的 JSON：隨便的文字'); };
  const r = await post('/api/vibe', { text: '我想要可以匯出報表' });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'claude 的回應不是預期的 JSON：隨便的文字', '錯誤訊息照原樣');
  assert.equal(calls.length, 1, '不用純文字模式重試');
  await useClaude();
});

test('AC12.5 假 claude 的 vibe 失敗與未知提示詞', async () => {
  // 真的 claude runner（結構化版）→ spec-fake-claude.js：［需求簡報］回 brief；FAKE_VIBE_BAD=1 回非 JSON 文字
  let r = await post('/api/vibe', { text: '我想要可以匯出報表', model: 'haiku' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.brief.schemaVersion, 1);
  assert.ok(r.brief.open.some((q) => q.resolveBy === 'lookup') && r.brief.open.some((q) => q.resolveBy === 'human'));
  process.env.FAKE_VIBE_BAD = '1';
  try {
    r = await post('/api/vibe', { text: '我想要可以匯出報表', model: 'haiku' });
    assert.equal(r.ok, false);
    assert.match(r.error, /不是預期的 JSON/);
  } finally { delete process.env.FAKE_VIBE_BAD; }
  // 沒有任何標記的提示詞：照舊回 is_error「假 claude 不認得這個步驟」
  const out = execFileSync(process.execPath, [path.join(HERE, 'spec-fake-claude.js')], { input: '隨便一段話', env: { ...process.env, FAKE_DELAY: '0' }, encoding: 'utf8' });
  const res = out.trim().split('\n').map((l) => JSON.parse(l)).find((e) => e.type === 'result');
  assert.equal(res.is_error, true);
  assert.match(res.result, /假 claude 不認得這個步驟/);
});
