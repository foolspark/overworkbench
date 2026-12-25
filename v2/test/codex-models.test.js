// T-002 #130：codex 的模型清單——adapter 的 models()（讀 CODEX_HOME/models_cache.json、退回 `codex debug models`、失敗回空清單）、
// GET /api/agents/models（只有啟用的 agent 才讀）、前端 agents-map.js 的 modelOptions。
// 只用假 codex（fake-codex.cjs）＋拋棄式 CODEX_HOME，不碰使用者真的 ~/.codex。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FAKE = fileURLToPath(new URL('./fake-codex.cjs', import.meta.url));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-codex-models-'));
const UH = path.join(ROOT, 'home');
const CODEX_HOME = path.join(ROOT, 'codex-home');
for (const d of [UH, CODEX_HOME]) fs.mkdirSync(d, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude');
process.env.CODEX_HOME = CODEX_HOME;
process.env.CC_CODEX_BIN = FAKE;
delete process.env.FAKE_CODEX_MODELS;

const agents = await import('../core/agents/index.js');
const codex = agents.get('codex');
const web = await import('../web/js/agents-map.js');
after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

const CACHE = path.join(CODEX_HOME, 'models_cache.json');
const entry = (slug, priority, extra = {}) => ({ slug, display_name: slug.toUpperCase(), description: `${slug} 說明`, visibility: 'list', priority, supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }], ...extra });
const writeCache = (models) => fs.writeFileSync(CACHE, JSON.stringify({ fetched_at: '2026-11-22T00:00:00Z', client_version: '0.171.0', models }));
const env = () => ({ ...process.env, CODEX_HOME });

test('models()：讀 models_cache.json，只列 visibility:list、依 priority 排序，帶名稱、說明與該模型的思考強度', async () => {
  writeCache([entry('b-model', 2), entry('hidden', 0, { visibility: 'hide' }), entry('a-model', 1), { display_name: '沒有 slug' }]);
  const ms = await codex.models({ bin: FAKE, env: env() });
  assert.deepEqual(ms, [
    { value: 'a-model', name: 'A-MODEL', desc: 'a-model 說明', efforts: ['low', 'high'] },
    { value: 'b-model', name: 'B-MODEL', desc: 'b-model 說明', efforts: ['low', 'high'] },
  ]);
});

test('models()：沒有快取檔或壞掉 → 退回 `codex debug models`', async () => {
  fs.rmSync(CACHE, { force: true });
  const ms = await codex.models({ bin: FAKE, env: { ...env(), FAKE_CODEX_MODELS: JSON.stringify({ models: [entry('from-debug', 1)] }) } });
  assert.deepEqual(ms.map((m) => m.value), ['from-debug']);
  fs.writeFileSync(CACHE, '{壞掉');
  const ms2 = await codex.models({ bin: FAKE, env: { ...env(), FAKE_CODEX_MODELS: JSON.stringify({ models: [entry('from-debug', 1)] }) } });
  assert.deepEqual(ms2.map((m) => m.value), ['from-debug']);
});

test('models()：快取檔與 debug models 都拿不到（指令失敗、輸出不是 JSON、逾時、找不到指令）→ 空清單、不丟錯', async () => {
  fs.rmSync(CACHE, { force: true });
  for (const mode of ['fail', 'garbage']) assert.deepEqual(await codex.models({ bin: FAKE, env: { ...env(), FAKE_CODEX_MODELS: mode } }), [], mode);
  assert.deepEqual(await codex.models({ bin: FAKE, env: { ...env(), FAKE_CODEX_MODELS: 'hang' }, timeout: 300 }), [], 'hang');
  assert.deepEqual(await codex.models({ bin: path.join(ROOT, 'nope'), env: env() }), [], '找不到指令');
  assert.deepEqual(await codex.models({ bin: null, env: env() }), [], '沒有 bin 也只讀快取');
});

test('models()：沒有 bin 時照樣讀快取檔（不必執行 codex）', async () => {
  writeCache([entry('only-cache', 1)]);
  assert.deepEqual((await codex.models({ bin: null, env: env() })).map((m) => m.value), ['only-cache']);
});

test('claude 與 gemini 沒有 models 成員（claude 走 /api/models、gemini 沒有清單來源，D10）', () => {
  assert.equal(agents.get('claude').models, undefined);
  assert.equal(agents.get('gemini').models, undefined);
});

test('modelOptions：claude 用 S.models（不補項目）；有清單的 agent 用它（CLI 預設在最前）；拿不到或沒有清單＝只有 CLI 預設', () => {
  const claudeModels = [{ value: 'default', name: 'Default' }, { value: 'opus', name: 'Opus', desc: 'd' }];
  assert.deepEqual(web.modelOptions('claude', { models: claudeModels, agentModels: {} }), [
    { value: 'default', name: 'CLI 預設' }, { value: 'opus', name: 'Opus', desc: 'd' },
  ]);
  assert.deepEqual(web.modelOptions('codex', { models: claudeModels, agentModels: { codex: [{ value: 'gpt-x', name: 'GPT-X', desc: 'x', efforts: ['low'] }] } }), [
    { value: 'default', name: 'CLI 預設' }, { value: 'gpt-x', name: 'GPT-X', desc: 'x', efforts: ['low'] },
  ]);
  for (const am of [{}, { codex: [] }, { codex: null }]) assert.deepEqual(web.modelOptions('codex', { models: claudeModels, agentModels: am }), [{ value: 'default', name: 'CLI 預設' }]);
  assert.deepEqual(web.modelOptions('gemini', { models: claudeModels }), [{ value: 'default', name: 'CLI 預設' }]);
  // claude 不補「CLI 預設」（與改動前的新對話框、Agent 頁的 claude 下拉相同）：清單沒有 default 就沒有
  assert.deepEqual(web.modelOptions('claude', { models: [{ value: 'opus', name: 'Opus' }] }), [{ value: 'opus', name: 'Opus' }]);
  assert.deepEqual(web.modelOptions('claude', { models: [] }), []);
});

// ── 路由 ──
let srv, base, H;
const get = (p) => fetch(base + p, { headers: H }).then((r) => r.json());
const post = (p, b) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then((r) => r.json());
before(async () => {
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { await srv?.shutdown({ waitPty: true }); });

test('GET /api/agents/models：codex 沒啟用 → 空清單、不執行 codex、不讀 CODEX_HOME 的快取', async () => {
  writeCache([entry('should-not-see', 1)]);
  const touched = path.join(CODEX_HOME, 'fake-codex-touched');
  fs.rmSync(touched, { force: true });
  assert.deepEqual(await get('/api/agents/models?id=codex'), { ok: true, agent: 'codex', models: [] });
  assert.equal(fs.existsSync(touched), false, '沒有執行 codex');
});

test('GET /api/agents/models：啟用後回快取裡的清單；claude／gemini／不認得的 id 回空清單（claude 照舊走 /api/models）', async () => {
  assert.equal((await post('/api/settings', { agents: { codex: { enabled: true } } })).ok, true);
  writeCache([entry('gpt-b', 2), entry('gpt-a', 1)]);
  const r = await get('/api/agents/models?id=codex');
  assert.equal(r.ok, true); assert.deepEqual(r.models.map((m) => m.value), ['gpt-a', 'gpt-b']);
  // 分頁 agent（x-cc-agent）是 claude 也照樣拿得到：從 claude 分頁開新對話框選 codex
  const r2 = await fetch(base + '/api/agents/models?id=codex', { headers: { ...H, 'x-cc-agent': 'claude' } }).then((x) => x.json());
  assert.deepEqual(r2.models.map((m) => m.value), ['gpt-a', 'gpt-b']);
  for (const id of ['claude', 'gemini']) assert.deepEqual(await get('/api/agents/models?id=' + id), { ok: true, agent: id, models: [] }, id);
  assert.equal((await get('/api/agents/models?id=nope')).ok, false);
});
