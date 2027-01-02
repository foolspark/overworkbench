// T-011 A 段：插件 registry（core/plugins.js 的 registry、前端 web/js/registry-map.js、GET /api/plugins/registry）。
// 拋棄式 CC_HOME；claude 指令一律經 plugins.useFakeCli 注入的假實作（記下每次呼叫），不碰真的 claude。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-reg-'));
const CCH = path.join(ROOT, 'cc');
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CCH;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'no-such-claude');
const WEB = fileURLToPath(new URL('../web/js/', import.meta.url));
const IDS = ['devflow', 'feedback', 'grill', 'handoff', 'knowledge', 'notes', 'quota', 'remote', 'spec', 'tabcolor', 'themes', 'vibe'];

const plugins = await import('../core/plugins.js');
const { registry } = plugins;
const fe = await import('../web/js/registry-map.js');
const { agentInfo } = await import('../server/routes/agents.js');

const calls = [];
const fakeCli = (args, { cwd } = {}) => { calls.push({ args, cwd }); return { code: 0, out: '[]', err: '' }; };

let srv, base, H;
before(async () => {
  fs.mkdirSync(path.join(CCH, 'cc-client'), { recursive: true });
  fs.writeFileSync(path.join(CCH, 'cc-client', 'v2-settings.json'), JSON.stringify({ pluginBase: 'full', plugins: {}, agents: { claude: { enabled: true } } }));
  plugins.useFakeCli?.(fakeCli);
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
  base = srv.url.replace(/\/$/, ''); H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { await srv?.shutdown(); plugins.useFakeCli?.(null); try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });
const getJ = (p, h = {}) => fetch(base + p, { headers: { ...H, ...h } }).then((r) => r.json());
const raw = (id) => JSON.parse(fs.readFileSync(path.join(plugins.FEATURES_ROOT, id, 'plugin.json'), 'utf8'));

test('AC1.1 registry API 從 manifest 讀出 contributes 與 explicit 且不跑 claude', async () => {
  const want = IDS.map((id) => { const m = raw(id); return { id, tier: m.tier, explicit: m.tier === 'optional', contributes: m.contributes, ...(Array.isArray(m.agents) && m.agents.length ? { agents: m.agents } : {}) }; });
  for (const w of want) assert.ok(w.contributes && typeof w.contributes === 'object', `${w.id} 的 plugin.json 有 contributes`);
  const norm = (c) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, [...v]]));
  assert.deepEqual(registry.list().map((m) => ({ id: m.id, tier: m.tier, explicit: m.explicit, contributes: norm(m.contributes), ...(m.agents ? { agents: m.agents } : {}) })), want);
  calls.length = 0;
  const r = await getJ('/api/plugins/registry');
  assert.equal(r.ok, true);
  assert.deepEqual(r.list, want, '/api/plugins/registry 只回 id、tier、explicit、contributes、agents');
  for (const x of r.list) assert.deepEqual(Object.keys(x).filter((k) => !['id', 'tier', 'explicit', 'contributes', 'agents'].includes(k)), [], x.id);
  assert.equal(calls.length, 0, '這支 API 不呼叫 claude');
  await getJ('/api/plugins');
  assert.ok(calls.length > 0, '對照：/api/plugins 會跑 claudeStatus（假 claude 收得到呼叫）');
  const store = fs.readFileSync(path.join(WEB, 'store.js'), 'utf8');
  assert.ok(!/EXPLICIT_PLUGINS/.test(store), 'store.js 不再寫死 EXPLICIT_PLUGINS');
});

test('AC1.4 contributes 有未知類型時測試失敗', () => {
  // 檢查函式：未知類型、值不是字串陣列都點名包 id 與鍵
  const bad = plugins.contribErrors({ id: 'knowledge', contributes: { menu: ['kb-btn'], sidebar: ['x'], inspector: 'related' } });
  assert.ok(bad.some((e) => e.includes('knowledge') && e.includes('sidebar')), bad.join('\n'));
  assert.ok(bad.some((e) => e.includes('knowledge') && e.includes('inspector')), bad.join('\n'));
  assert.deepEqual(plugins.contribErrors({ id: 'x', contributes: { menu: ['a'], api: ['^/api/x$'] } }), []);
  assert.ok(plugins.contribErrors({ id: 'x', contributes: { api: ['('] } }).some((e) => e.includes('api')), 'api 要是合法 regex');
  assert.deepEqual(plugins.CONTRIB_KINDS, ['menu', 'command', 'inspector', 'settings', 'actions', 'api', 'routes']);
  // 內建 12 包：每一包的 contributes 都只用認得的類型
  const errs = IDS.flatMap((id) => plugins.contribErrors(raw(id)));
  assert.deepEqual(errs, []);
  // 前端找不到對應入口的 inspector id 也要點名（S3 起實際比對前端原始碼）
  const front = 'plug.on(\'knowledge.related\')';
  const miss = plugins.frontContribErrors([{ id: 'knowledge', contributes: { inspector: ['related', 'ghost'] } }], front);
  assert.ok(miss.some((e) => e.includes('knowledge') && e.includes('ghost')), miss.join('\n'));
  assert.ok(!miss.some((e) => e.includes('related')), miss.join('\n'));
});

// settings 的組合：plugins[id] 為 true／false／未設 × pluginBase 為 full／minimal（claude 啟用；另一組 claude 關掉看 declOn）
const combos = [];
for (const base of ['full', 'minimal']) for (const v of [true, false, undefined]) for (const claude of [true, false])
  for (const id of IDS) combos.push({ id, se: { pluginBase: base, plugins: v === undefined ? {} : { [id]: v }, agents: { claude: { enabled: claude }, codex: { enabled: !claude } } } });

test('AC2.1 前後端開關真值表逐格一致（含 explicit）', () => {
  const info = registry.list().map((m) => ({ id: m.id, tier: m.tier, explicit: m.explicit, contributes: m.contributes, ...(m.agents ? { agents: m.agents } : {}) }));
  const ag = agentInfo({ se: null });
  for (const { id, se } of combos) {
    const tag = `${id} ${JSON.stringify(se)}`;
    assert.equal(registry.switch(se, id), fe.switchOf(info, se, id), 'switch ' + tag);
    assert.equal(registry.switch(se, id), plugins.switchOn(se, plugins.get(id)), 'switch＝switchOn ' + tag);
    assert.equal(registry.active(se, id), fe.onOf(info, ag, se, id, null), 'active ' + tag);
    assert.equal(registry.active(se, id), plugins.activeOn(se, plugins.get(id)), 'active＝activeOn ' + tag);
    for (const agent of ['claude', 'codex']) assert.equal(registry.active(se, id, agent), fe.onOf(info, ag, se, id, agent), `active(${agent}) ${tag}`);
  }
  const full = { pluginBase: 'full', plugins: {}, agents: { claude: { enabled: true } } };
  assert.deepEqual(IDS.filter((id) => !registry.switch(full, id)), ['quota', 'remote'], 'pluginBase:full 且未設時只有 quota、remote 是關的');
  assert.equal(registry.active(full, 'nope'), false, '沒這包＝關（pluginActive）');
});

// 起一個只做啟動設定的子行程：各自的拋棄式 CC_HOME，印出啟動後的設定
const bootSettings = (home) => {
  const code = `const { start } = await import(${JSON.stringify(new URL('../server/index.js', import.meta.url).href)});
    const s = await start({ port: 0, ptySpawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
    const { settings } = await import(${JSON.stringify(new URL('../core/settings.js', import.meta.url).href)});
    const se = await settings.get(); process.stdout.write(JSON.stringify({ pluginBase: se.pluginBase, plugins: se.plugins }));
    await s.shutdown(); process.exit(0);`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, CC_HOME: home }, encoding: 'utf8', timeout: 60000 }));
};

test('AC2.2 全新安裝改為建議級全開（T-038 S10：pluginBase:full＋pluginsTiered），既有安裝凍結成明確布林', () => {
  const fresh = path.join(ROOT, 'fresh');
  const a = bootSettings(fresh);
  assert.equal(a.pluginBase, 'full');
  assert.deepEqual(a.plugins, {}, '全新安裝不寫 plugins，建議級靠 tier 開、選用級（quota、remote）不開');
  // 只有無關設定、沒判定過 pluginBase：同樣算全新安裝（不看設定檔存不存在）
  const old = path.join(ROOT, 'old'); fs.mkdirSync(path.join(old, 'cc-client'), { recursive: true });
  fs.writeFileSync(path.join(old, 'cc-client', 'v2-settings.json'), JSON.stringify({ theme: 'dark' }));
  const b = bootSettings(old);
  assert.equal(b.pluginBase, 'full');
  assert.deepEqual(b.plugins, {});
  // 既有安裝（pluginBase 已判定）：沒有明確值的包凍結成布林，quota、remote 關
  const up = path.join(ROOT, 'up'); fs.mkdirSync(path.join(up, 'cc-client'), { recursive: true });
  fs.writeFileSync(path.join(up, 'cc-client', 'v2-settings.json'), JSON.stringify({ pluginBase: 'full' }));
  const c = bootSettings(up);
  assert.equal(c.plugins.feedback, true); assert.equal(c.plugins.quota, false); assert.equal(c.plugins.remote, false);
});

test('AC2.4 apiGate 先判 off 再判 unsupported，且回應形狀不變', async () => {
  const { settings } = await import('../core/settings.js');
  await settings.update((d) => { d.plugins = { knowledge: false }; });
  const off = await getJ('/api/knowledge/related?text=x', { 'x-cc-agent': 'codex' });
  assert.deepEqual(off, { ok: false, off: true, error: '「知識庫」插件未啟用（設定 → 插件）' }, '關著時就算 agent 不符也先回 off');
  await settings.update((d) => { d.plugins = { knowledge: true }; });
  const no = await getJ('/api/knowledge/related?text=x', { 'x-cc-agent': 'codex' });
  assert.equal(no.ok, false); assert.equal(no.unsupported, true); assert.match(no.error, /不支援這個分頁的 agent（codex）/);
  const list = (await getJ('/api/plugins')).list;
  for (const m of list) {
    if (raw(m.id).agents?.length) assert.deepEqual(m.agents, raw(m.id).agents, m.id);
    else assert.ok(!('agents' in m), `${m.id} 沒宣告 agents（或寫 []＝通用）就沒有 agents 鍵`);
  }
  await settings.update((d) => { d.plugins = {}; });
});

test('AC2.5 claudeStatus 的手動／部分判斷照舊', async () => {
  const claudeHome = (await import('../core/agents/index.js')).get('claude').home;
  fs.mkdirSync(path.dirname(claudeHome.settings), { recursive: true });
  // handoff 兩條 hook 都手動掛在假 CC_HOME 的 settings.json＝manual；只掛一條＝partial
  const hooks = (cmds) => fs.writeFileSync(claudeHome.settings, JSON.stringify({ hooks: { Stop: [{ hooks: cmds.map((c) => ({ type: 'command', command: c })) }] } }));
  const stat = async () => (await plugins.claudeStatus({ listInstalled: async () => [] }));
  hooks(['node "$HOME/.claude/hooks/handoff-guard.js"', 'node "$HOME/.claude/hooks/issues-hint.js"']);
  assert.equal((await stat()).handoff.state, 'manual');
  hooks(['node "$HOME/.claude/hooks/handoff-guard.js"']);
  assert.equal((await stat()).handoff.state, 'partial');
  // manualSkills：~/.claude/skills/tech-kb/SKILL.md＋hook＝manual
  hooks(['node "$HOME/.claude/hooks/tech-kb-hint.js"']);
  assert.equal((await stat()).knowledge.state, 'partial');
  fs.mkdirSync(path.join(claudeHome.skills, 'tech-kb'), { recursive: true }); fs.writeFileSync(path.join(claudeHome.skills, 'tech-kb', 'SKILL.md'), '---\nname: tech-kb\n---\n');
  assert.equal((await stat()).knowledge.state, 'manual');
  // 手動已裝時拒絕安裝 plugin，而且沒有呼叫 claude
  hooks(['node "$HOME/.claude/hooks/handoff-guard.js"', 'node "$HOME/.claude/hooks/issues-hint.js"']);
  calls.length = 0;
  await assert.rejects(plugins.claudeOp('handoff', 'install', { status: () => plugins.claudeStatus({ listInstalled: async () => [] }) }), /手動/);
  assert.equal(calls.length, 0);
  fs.rmSync(claudeHome.settings);
});

// ── S2：伺服器端閘控遷移到 registry ──
const { miniApp } = await import('./t011-helpers.js');

test('AC2.3 遠端裝置開關 remote、quota 兩個入口都回 403', async () => {
  const { settings } = await import('../core/settings.js');
  await settings.update((d) => { d.plugins = {}; });
  const before = fs.readFileSync(path.join(CCH, 'cc-client', 'v2-settings.json'), 'utf8');
  const mountPlugins = (await import('../server/routes/plugins.js')).default;
  const mountMisc = (await import('../server/routes/misc.js')).default;
  const app = await miniApp([mountPlugins, mountMisc], { convs: async () => [], terms: { list: () => [] }, updateSchedule: { sync() {} } });
  try {
    for (const id of ['remote', 'quota']) {
      const t = await app.post('/api/plugins/toggle', { id, on: true }, { remote: true });
      assert.equal(t.status, 403, `toggle ${id}`); assert.equal(t.ok, false);
      const p = await app.post('/api/settings', { plugins: { [id]: true } }, { remote: true });
      assert.equal(p.status, 403, `settings ${id}`); assert.equal(p.ok, false);
    }
    assert.equal(fs.readFileSync(path.join(CCH, 'cc-client', 'v2-settings.json'), 'utf8'), before, '設定檔沒變');
    assert.equal((await settings.get()).plugins.remote, undefined);
  } finally { await app.close(); }
});

// B9 的五個呼叫點：遷移後一律問 registry.switch（不准換成 active）；行為快照在 t011-baseline.test.js
const SWITCH_SITES = [['../server/wshub.js', 'grill'], ['../server/routes/view.js', 'notes'], ['../../features/handoff/server/issues.js', 'handoff'], ['../../features/spec/server/spec.js', 'handoff'], ['../core/actions.js', null]];
test('AC2.6 只看開關的伺服器呼叫點語意不變（switch＝switchOn）', () => {
  for (const [f, id] of SWITCH_SITES) {
    const src = fs.readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
    assert.ok(!/(?<![\w$])isOn\(/.test(src), `${f} 不再直接呼叫 isOn`);
    assert.ok(id ? src.includes(`registry.switch(`) && src.includes(`'${id}')`) : /registry\.switch\(se, a\.plugin\)/.test(src), `${f} 改問 registry.switch`);
  }
  const full = { pluginBase: 'full', plugins: {}, agents: { claude: { enabled: true } } };
  assert.equal(registry.switch(full, 'quota'), false);
  assert.equal(registry.switch(full, 'quota'), plugins.switchOn(full, plugins.get('quota')));
  // 這五個點都不是 explicit 包：switch 與舊的 isOn 逐格相同
  for (const { id, se } of combos) if (['grill', 'notes', 'handoff', 'spec', 'devflow', 'knowledge'].includes(id)) assert.equal(registry.switch(se, id), plugins.isOn(se, id), `${id} ${JSON.stringify(se)}`);
});

// AC11.1／AC11.3：只掃 index.js 的守門清單要連新拆出的檔一起掃；清單裡的檔不存在或是空的就直接失敗（不變成空字串靜默放行）
const readGuarded = (f) => {
  const src = fs.readFileSync(path.isAbsolute(f) ? f : fileURLToPath(new URL(f, import.meta.url)), 'utf8'); // 檔不存在會丟 ENOENT
  assert.ok(src.trim().length > 0, `${f} 內容不可為空`);
  return src;
};
test('AC11.1 守門清單含 wshub.js、watchhub.js，且新檔不含禁用字樣', () => {
  const sets = {
    agents: ['../core/account.js', '../core/plugins.js', '../core/feedback.js', '../server/index.js', '../server/wshub.js', '../server/watchhub.js', '../server/routes/misc.js'],
    sessionstore: ['../core/pty.js', '../server/index.js', '../server/wshub.js', '../server/watchhub.js', '../server/routes/conversations.js', '../core/conversations.js'],
  };
  for (const [name, list] of Object.entries(sets)) {
    const own = fs.readFileSync(fileURLToPath(new URL(`./${name}.test.js`, import.meta.url)), 'utf8');
    for (const f of ['server/wshub.js', 'server/watchhub.js']) assert.ok(own.includes(`'../${f}'`), `${name}.test.js 的清單含 ${f}`);
    for (const f of list) {
      const s = readGuarded(f);
      assert.doesNotMatch(s, /import \{[^}]*\b(claudeBin|interactiveEnv|relayArgs|openExternal)\b[^}]*\} from '[^']*claude\.js'/, f);
      assert.doesNotMatch(s, /from '[^']*jsonl\.js'/, f);
      assert.doesNotMatch(s, /PROJECTS_DIR/, f);
    }
  }
  const ws = readGuarded('../server/wshub.js');
  assert.ok(ws.includes('registry.switch(') && ws.includes("'grill')") && !/(?<![\w$])isOn\(/.test(ws), 'wshub.js 問 registry.switch 且不含 isOn(');
});

test('AC11.3 守門清單的檔不存在時直接失敗，不變空殼', () => {
  for (const f of ['../server/index.js', '../server/wshub.js', '../server/watchhub.js']) assert.ok(readGuarded(f).length > 100, `${f} 存在且非空`);
  assert.throws(() => readGuarded('../server/nope.js'), /ENOENT|no such file/);
  const tmp = path.join(ROOT, 'empty-guard.js');
  fs.mkdirSync(ROOT, { recursive: true }); fs.writeFileSync(tmp, '');
  assert.throws(() => readGuarded(tmp), /不可為空/);
});

test('AC3.2 不走 apiGate 的 handoff 與 notes 路徑關掉時也擋下', async () => {
  const { settings } = await import('../core/settings.js');
  assert.ok(registry.get('handoff').contributes.routes.some((re) => new RegExp(re).test('/api/issues')), 'handoff 宣告了 /api/issues');
  assert.ok(registry.get('notes').contributes.routes.some((re) => new RegExp(re).test('/view/x/y/z/a.md')), 'notes 宣告了 /view/');
  await settings.update((d) => { d.plugins = { handoff: false, notes: false }; });
  assert.deepEqual(await getJ('/api/issues'), { ok: true, dirs: [], off: true }, 'issues.js 的回應不變');
  const v = await fetch(base + '/view/11111111-1111-4111-8111-111111111111/' + 'a'.repeat(32) + '/eA/x.md');
  assert.equal(v.status, 404); assert.equal(await v.text(), 'not found', 'view.js 的回應不變');
  await settings.update((d) => { d.plugins = {}; });
});

// ── S3：前端閘控遷移到 registry ──
const FORBID = /(?<![\w$])(pluginOn|pluginSwitch|bgPlugOn|pluginFitsAgent|isOn|switchOn|activeOn|pluginActive)\(/;
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.js') ? [path.join(d, e.name)] : []));
const V2 = fileURLToPath(new URL('..', import.meta.url));
const frontSrc = () => walk(path.join(V2, 'web', 'js')).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
// 前端問 registry 的 key：plug.on／bg／fits／switch('<包 id>[.<入口 id>]')
const frontKeys = () => [...new Set([...frontSrc().matchAll(/plug\.(on|bg|fits|switch)\('([a-z][a-z0-9-]*)(?:\.([a-z0-9-]+))?'/g)].map((m) => `${m[1]} ${m[2]}${m[3] ? '.' + m[3] : ''}`))];

const forbidScan = (files) => {
  const allow = new Set([path.join(V2, 'core', 'plugins.js'), path.join(V2, 'web', 'js', 'registry-map.js')]);
  const bad = [];
  for (const f of files) {
    if (allow.has(f)) continue;
    fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((ln, i) => {
      if (!FORBID.test(ln)) return;
      // store.js：只準有舊名轉接函式的定義本身（export const pluginOn = …）與轉接之間的互相呼叫
      if (f.endsWith(path.join('web', 'js', 'store.js')) && /^export const (pluginSwitch|pluginOn|bgPlugOn|pluginFitsAgent) = /.test(ln)) return;
      bad.push(`${path.relative(V2, f)}:${i + 1}: ${ln.trim().slice(0, 120)}`);
    });
  }
  return bad;
};

test('AC1.2 閘控呼叫全部經過 registry（靜態掃描）', () => {
  const featFiles = walk(path.join(V2, '..', 'features'));
  assert.ok(featFiles.some((f) => f.includes(`${path.sep}server${path.sep}`)), 'features/*/server 有檔可掃（空殼不放行）');
  const bad = forbidScan([...['web/js', 'server', 'core'].flatMap((d) => walk(path.join(V2, d))), ...featFiles]);
  assert.deepEqual(bad, []);
  // 前端用到的每個 key 都寫在 manifest 的 contributes；宣告的入口在前端都找得到（AC1.4 的前端那一半）
  const reg = registry.info();
  for (const k of frontKeys()) {
    const [, key] = k.split(' '); const [id, item] = key.split('.');
    const m = reg.find((x) => x.id === id); assert.ok(m, `${k}：沒有這包`);
    if (item) assert.ok(Object.values(m.contributes).some((v) => v.includes(item)), `${k}：contributes 沒有宣告「${item}」`);
  }
  assert.deepEqual(plugins.frontContribErrors(reg, frontSrc()), []);
});

test('AC1.5 registry 資料到達前 explicit 當關、入口不閃現', () => {
  const se = { pluginBase: 'full', plugins: {}, agents: { claude: { enabled: true } } };
  const ag = agentInfo({ se: null });
  const reg = registry.info();
  for (const key of ['quota.quota', 'remote.peers', 'remote.remote']) {
    assert.equal(fe.onOf(null, ag, se, key, 'claude'), false, `到達前 ${key}`);
    assert.equal(fe.onOf(reg, ag, se, key, 'claude'), false, `到達後 ${key}`);
  }
  assert.equal(fe.onOf(reg, ag, se, 'knowledge.kb-btn', 'claude'), true, '對照：非 explicit 的照 pluginBase');
  // 開機只多抓 /api/plugins/registry：/api/plugins 只有設定頁的插件頁在抓
  const store = fs.readFileSync(path.join(WEB, 'store.js'), 'utf8');
  assert.match(store, /loadRegistry\(\)/); assert.match(store, /api\.get\('\/api\/plugins\/registry'\)/);
  const hits = walk(path.join(V2, 'web', 'js')).filter((f) => /['`]\/api\/plugins['`?]/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.basename(f));
  assert.deepEqual(hits, ['settings.js']);
});

// 每個 api／routes regex 造一個會命中的網址
const sampleUrl = (re) => re.replace(/^\^/, '').replace(/\[\^\/\]\+/g, 'x').replace(/\(\/\|\$\)/g, '').replace(/\$$/, '').replace(/\/$/, '/x/y/z/a.md');
test('AC3.1 每個插件關掉時入口與 API 都不見（表格驅動 12 包）', async () => {
  const { settings } = await import('../core/settings.js');
  const reg = registry.info(), keys = frontKeys();
  const ag = { ...agentInfo({ se: null }), bgJobs: undefined }; // bgJobs 不給＝bgPick 不擋（這裡只看開關）
  const on = Object.fromEntries(IDS.map((id) => [id, true]));
  const seOf = (plugs) => ({ pluginBase: 'full', plugins: plugs, agents: { claude: { enabled: true } } });
  const vis = (se, k) => { const [how, key] = k.split(' '); return how === 'switch' ? fe.switchOf(reg, se, key) : how === 'fits' ? fe.fitsOf(reg, ag, se, key, 'claude') : fe.onOf(reg, ag, se, key, 'claude'); };
  for (const k of keys) assert.equal(vis(seOf(on), k), true, `全開時 ${k} 出現`);
  for (const id of IDS) {
    const off = { ...on }; if (raw(id).tier === 'optional') delete off[id]; else off[id] = false;
    for (const k of keys) {
      const mine = k.split(' ')[1].split('.')[0] === id, fits = k.startsWith('fits ');
      assert.equal(vis(seOf(off), k), fits ? true : !mine, `${id} 關掉時 ${k}`);
    }
    // 該包宣告的每條 api 都回 off；routes 照原本的未啟用回應
    await settings.update((d) => { d.pluginBase = 'full'; d.plugins = off; });
    for (const re of registry.get(id).contributes.api || []) {
      const r = await getJ(sampleUrl(re));
      assert.equal(r.off, true, `${id} 的 ${re}（${sampleUrl(re)}）`);
    }
    for (const re of registry.get(id).contributes.routes || []) {
      const u = sampleUrl(re);
      if (u.startsWith('/api/issues')) assert.deepEqual(await getJ(u), { ok: true, dirs: [], off: true });
      else { const v = await fetch(base + u); assert.equal(v.status, 404, u); }
    }
  }
  // fits 的入口（資訊欄接續卡片）靠資料：handoff 關掉時對話清單不帶接續
  await settings.update((d) => { d.plugins = {}; });
});

test('AC3.3 全開時入口清單與遷移前快照相同', () => {
  const snap = JSON.parse(fs.readFileSync(new URL('./t011-entries.snap.json', import.meta.url), 'utf8'));
  const afterF = new URL('./t011-entries.after.json', import.meta.url);
  assert.ok(fs.existsSync(afterF), '遷移後的入口清單（離屏自檢量出來的 t011-entries.after.json）');
  assert.deepEqual(JSON.parse(fs.readFileSync(afterF, 'utf8')), snap);
  // vibe、spec 還要符合 bgOk：沒有 runner 做得到時入口不出現
  const reg = registry.info(), se = { pluginBase: 'full', plugins: { vibe: true, spec: true }, agents: { claude: { enabled: true } } };
  const ag = agentInfo({ se });
  for (const key of ['vibe.vibe-btn', 'spec.spec-btn']) {
    assert.equal(fe.bgOf(reg, ag, se, key, 'claude'), true, key);
    assert.equal(fe.bgOf(reg, { ...ag, bgJobs: { ...ag.bgJobs, [key.split('.')[0]]: ['no-such-capability'] } }, se, key, 'claude'), false, `${key} 沒有 runner`);
  }
});

test('AC1.2 掃描對含禁用舊閘控呼叫的假 features 檔回報錯誤', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-reg-feat-'));
  try {
    const f = path.join(dir, 'fake.js');
    fs.writeFileSync(f, "if (pluginOn('notes')) {}\n");
    assert.equal(forbidScan([f]).length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
