// T-011 S1：插件閘控遷移到 registry 之前的特性快照（B4、B9、B11、B12、B20）。
// 走真的 server（拋棄式 CC_HOME、claude 指令不存在＝claudeStatus 一律 unknown、不跑任何 claude），
// 在幾組設定下記下 /api/plugins（去掉 claudeStatus）、/api/actions 的動作 id、/api/feedback/env 的插件清單、
// /api/issues 與 /view/ 的回應、spec 開跑的回應、/api/agents 的 plugins 欄位，與 t011-baseline.snap.json 逐欄比對。
// 快照在 720a234（遷移前）錄下；這份測試不依賴 registry 的任何內部 API，遷移前後是同一份。
// 重錄基準（只有刻意改變閘控行為時才做）：CC_SNAPSHOT_UPDATE=1 node --test v2/test/t011-baseline.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SNAP = fileURLToPath(new URL('./t011-baseline.snap.json', import.meta.url));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-t011b-'));
const CCH = path.join(ROOT, 'cc');
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CCH;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'no-such-claude'); // 不存在：claude plugin list 失敗＝unknown，不碰真的 claude
const PROJ = path.join(ROOT, 'work', 'proj');
const SID = '11111111-1111-4111-8111-111111111111';
let viewUrl = null; // 全開時從相關筆記拿到的簽章網址（之後每組設定都打同一個）
const IDS = ['devflow', 'feedback', 'grill', 'handoff', 'knowledge', 'notes', 'quota', 'remote', 'spec', 'tabcolor', 'themes', 'vibe'];

let srv, base, H, settings;
const get = (p, h = {}) => fetch(base + p, { headers: { ...H, ...h } }).then(async (r) => ({ status: r.status, body: await r.text() }));
const getJ = async (p, h) => JSON.parse((await get(p, h)).body);
const post = (p, b) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then((r) => r.json());

before(async () => {
  fs.mkdirSync(PROJ, { recursive: true });
  fs.writeFileSync(path.join(PROJ, 'ISSUES.md'), '- [ ] B-01 〔我〕〔執行〕甲\n');
  const dir = path.join(CCH, 'projects', PROJ.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(PROJ, '筆記.md'), '# 筆記\n');
  fs.writeFileSync(path.join(dir, SID + '.jsonl'), [
    { type: 'user', sessionId: SID, cwd: PROJ, timestamp: '2026-11-26T00:00:00Z', message: { role: 'user', content: 'x' } },
    { type: 'assistant', sessionId: SID, cwd: PROJ, timestamp: '2026-11-26T00:00:01Z', message: { content: [{ type: 'tool_use', id: 'a', name: 'Write', input: { file_path: path.join(PROJ, '筆記.md') } }] } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  fs.mkdirSync(path.join(CCH, 'cc-client'), { recursive: true });
  fs.writeFileSync(path.join(CCH, 'cc-client', 'v2-settings.json'), JSON.stringify({ pluginBase: 'full', plugins: {}, agents: { claude: { enabled: true }, codex: { enabled: true } } }));
  ({ settings } = await import('../core/settings.js'));
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
  base = srv.url.replace(/\/$/, ''); H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { await srv?.shutdown(); try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

const setSe = (fn) => settings.update(fn);
const strip = (m) => { const { claudeStatus, ...rest } = m; return { ...rest, claudeStatus: claudeStatus === null ? null : claudeStatus.state === 'unsupported' ? 'unsupported' : 'has' }; };

async function capture() {
  const plugins = (await getJ('/api/plugins')).list.map(strip);
  const actions = {};
  for (const ag of ['claude', 'codex']) actions[ag] = (await getJ('/api/actions', { 'x-cc-agent': ag })).list.filter((a) => a.builtin).map((a) => a.id);
  const env = ((await getJ('/api/feedback/env')).env || []).find(([k]) => k === '啟用的插件')?.[1] ?? null;
  const iss = await getJ('/api/issues');
  const issues = { ok: iss.ok, off: !!iss.off, unsupported: !!iss.unsupported, dirs: (iss.dirs || []).length };
  const issuesCodex = await getJ('/api/issues', { 'x-cc-agent': 'codex' });
  if (!viewUrl) { const n = await getJ(`/api/conversations/${SID}/notes`); viewUrl = n.items?.[0]?.view || null; }
  const view = viewUrl ? (await get(viewUrl)).status : 'no-url';
  const sp = await post('/api/spec/runs', { raw: ' ', project: PROJ });
  const agents = (await getJ('/api/agents')).plugins;
  return { plugins, actions, env, issues, issuesCodex: { ok: issuesCodex.ok, unsupported: !!issuesCodex.unsupported, off: !!issuesCodex.off }, view, spec: { ok: sp.ok, off: !!sp.off, unsupported: !!sp.unsupported }, agents };
}

test('T-011 基準：閘控相關回應在各組設定下與遷移前快照相同（B4、B9、B11、B12、B20）', async () => {
  const out = {};
  await setSe((d) => { d.pluginBase = 'full'; d.plugins = {}; d.agents.claude.enabled = true; d.agents.codex = { ...d.agents.codex, enabled: true }; });
  out.fullAllUnset = await capture();
  for (const id of IDS) {
    await setSe((d) => { d.plugins = { [id]: false }; });
    const c = await capture();
    out['off:' + id] = { actions: c.actions, env: c.env, issues: c.issues, view: c.view, spec: c.spec };
  }
  await setSe((d) => { d.plugins = Object.fromEntries(IDS.map((id) => [id, true])); });
  out.allTrue = await capture();
  await setSe((d) => { d.pluginBase = 'minimal'; d.plugins = {}; d.pluginsTiered = false; }); // T-038 S10：server 啟動已遷移（pluginsTiered:true）；舊規則的 minimal 要關掉 tier 才算
  out.minimal = await capture();
  // B9：grill、notes、handoff、spec 開關為 true，但 claude 關掉（declOn 為 false）
  await setSe((d) => { d.pluginBase = 'full'; d.plugins = { grill: true, notes: true, handoff: true, spec: true }; d.agents.claude.enabled = false; });
  out.claudeOff = await capture();
  // explicit：pluginBase:'full'、quota／remote 沒設
  await setSe((d) => { d.plugins = {}; d.agents.claude.enabled = true; });
  out.explicitUnset = (await capture()).plugins.filter((m) => m.explicit).map((m) => ({ id: m.id, on: m.on }));

  if (process.env.CC_SNAPSHOT_UPDATE) { fs.writeFileSync(SNAP, JSON.stringify(out, null, 1) + '\n'); return; }
  const snap = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
  // B4：/api/plugins 唯一允許新增的鍵是 contributes（T-011）與 tier（T-038 S8：刻意重錄，tier 也進快照）
  // version 的值在 S4、S8 刻意升版（AC13.2：改了 manifest 就升 App 端版號），只比鍵還在；contributes、tier 的值另有測試守（registry.test、tier.test）
  const noContrib = (x) => JSON.parse(JSON.stringify(x, (k, v) => (k === 'contributes' ? undefined : k === 'version' && typeof v === 'string' ? '<ver>' : v)));
  for (const k of Object.keys(snap)) assert.deepEqual(noContrib(out[k]), noContrib(snap[k]), k);
  for (const m of out.fullAllUnset.plugins) assert.deepEqual(Object.keys(m).filter((k) => !Object.keys(snap.fullAllUnset.plugins.find((x) => x.id === m.id)).includes(k)), [], `${m.id} 的鍵和快照一致`);
  for (const m of out.fullAllUnset.plugins) assert.ok(['recommended', 'optional'].includes(m.tier), `${m.id} 有 tier`);
});
