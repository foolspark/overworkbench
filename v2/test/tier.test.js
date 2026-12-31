// T-038 S8（O-15）：plugin.json 用 tier（core／recommended／optional）取代 explicit／defaultOn；
// 五處開關規則（後端 registry／quota／remote、前端 registry-map.js、packs.js packOn）逐格一致。
// 拋棄式 CC_HOME；claude 指令不存在，不碰真的 claude。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-tier-'));
const CCH = path.join(ROOT, 'cc');
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CCH;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'no-such-claude');

const IDS = ['devflow', 'feedback', 'grill', 'handoff', 'knowledge', 'notes', 'quota', 'remote', 'spec', 'tabcolor', 'themes', 'vibe'];
const plugins = await import('../core/plugins.js');
const packs = await import('../core/packs.js');
const quota = await import('../core/quota.js');
const remote = await import('../core/remote.js');
const fe = await import('../web/js/registry-map.js');
const { readManifests, lockErrors, LOCK_FILE, PLUGINS_DIR } = await import('./plugin-lock.js');
const { MARKETPLACE_ROOT } = await import('../core/plugin-roots.js');
const { registry } = plugins;

let srv, base, H;
before(async () => {
  fs.mkdirSync(path.join(CCH, 'cc-client'), { recursive: true });
  fs.writeFileSync(path.join(CCH, 'cc-client', 'v2-settings.json'), JSON.stringify({ pluginBase: 'full', plugins: {}, agents: { claude: { enabled: true } } }));
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
  base = srv.url.replace(/\/$/, ''); H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { await srv?.shutdown(); try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });
const getJ = (p) => fetch(base + p, { headers: H }).then((r) => r.json());
const rawJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const raw = (id) => rawJson(path.join(plugins.FEATURES_ROOT, id, 'plugin.json'));
const topVersion = (md, head) => { const sec = md.split(/^## /m).find((s) => s.startsWith(head)); const m = sec && sec.match(/^### (\d+\.\d+\.\d+)/m); return m ? m[1] : null; };

// feedback 1.1.0 → 1.2.0：依據 T-040 S9，頂列移除 #fb-btn 時刻意升版
// vibe 1.1.0 → 1.2.0、grill 1.2.0 → 1.3.0、spec 1.9.0 → 1.10.0：依據 T-042 S7，features 文案改描述「需求」入口時刻意升版
const APP_VERSIONS = { devflow: ['1.0.4', '1.1.0'], feedback: ['1.0.2', '1.2.0'], grill: ['1.1.2', '1.3.0'], handoff: ['1.5.0', '1.6.0'], knowledge: ['1.0.2', '1.1.0'], notes: ['1.2.2', '1.3.0'], quota: ['0.2.1', '0.3.0'], remote: ['0.1.3', '0.2.0'], spec: ['1.7.0', '1.10.0'], tabcolor: ['1.0.2', '1.1.0'], themes: ['1.0.2', '1.1.0'], vibe: ['1.0.2', '1.2.0'] };
const CLAUDE_VERSIONS = { handoff: '1.0.18', devflow: '1.0.0', grill: '1.0.0', knowledge: '1.0.0' };

test('AC6.1 plugin.json 改用 tier、升版與鎖檔、registry API 只多 tier', async () => {
  const ms = readManifests();
  assert.deepEqual(Object.keys(ms).sort(), IDS);
  for (const id of IDS) {
    const m = ms[id];
    assert.equal(m.tier, id === 'quota' || id === 'remote' ? 'optional' : 'recommended', `${id} 的 tier`);
    assert.ok(!('explicit' in m) && !('defaultOn' in m), `${id} 的 plugin.json 不再有 explicit／defaultOn`);
    assert.equal(m.version, APP_VERSIONS[id][1], `${id} 的 App 端版號`);
    const md = fs.readFileSync(path.join(PLUGINS_DIR, id, 'CHANGELOG.md'), 'utf8');
    assert.equal(topVersion(md, 'App 端'), APP_VERSIONS[id][1], `${id} CHANGELOG App 端最上段`);
  }
  assert.ok(!IDS.some((id) => ms[id].tier === 'core'), '本期沒有核心級插件');
  assert.deepEqual(ms.devflow.contributes.actions, ['b-wrap', 'b-review', 'b-test']);
  assert.deepEqual(ms.handoff.contributes.actions, ['b-resume-handoff']);
  assert.deepEqual(ms.knowledge.contributes.actions, ['b-kb-extract']);
  for (const [id, v] of Object.entries(CLAUDE_VERSIONS)) assert.equal(rawJson(path.join(MARKETPLACE_ROOT, id, 'claude', '.claude-plugin', 'plugin.json')).version, v, `${id} Claude 端版號不動`);
  assert.deepEqual(lockErrors(ms, rawJson(LOCK_FILE)), [], '鎖檔重產後 lockErrors 為空');

  // registry：id、tier、explicit、contributes（有宣告才有 agents）；explicit＝tier==='optional'
  const want = IDS.map((id) => { const m = raw(id); return { id, tier: m.tier, explicit: m.tier === 'optional', contributes: m.contributes, ...(Array.isArray(m.agents) && m.agents.length ? { agents: m.agents } : {}) }; });
  const r = await getJ('/api/plugins/registry');
  assert.deepEqual(r.list, want);
  assert.deepEqual(JSON.parse(JSON.stringify(registry.info())), want);
  // /api/plugins：list() 照舊輸出 explicit 與 defaultOn（feedback 為 true，其餘 false），另多 tier
  const all = (await getJ('/api/plugins')).list.filter((m) => !m.user);
  assert.deepEqual(all.filter((m) => m.defaultOn).map((m) => m.id), ['feedback']);
  assert.deepEqual(all.filter((m) => m.explicit).map((m) => m.id), ['quota', 'remote']);
  for (const m of all) assert.equal(m.tier, raw(m.id).tier, m.id);
  // 快照只多 tier（t011-baseline 比對其餘欄位）
  const snap = rawJson(path.join(import.meta.dirname, 't011-baseline.snap.json'));
  for (const p of snap.fullAllUnset.plugins) assert.equal(p.tier, raw(p.id).tier, `${p.id} 快照有 tier`);
});

// ── AC6.2 真值表 ──
const LEGACY = ['feedback'];
// 規則（後端、前端、packOn 都要等於這個）：core 一律開；optional（explicit）只認 true；明確布林照它；
// pluginsTiered 設了時 recommended 開；其餘走舊規則（full 開；pluginBase null 時 LEGACY_DEFAULT_ON 開）
const want = (tier, id, v, tiered, base) => {
  if (tier === 'core') return true;
  if (tier === 'optional') return v === true;
  if (typeof v === 'boolean') return v;
  if (tiered && tier === 'recommended') return true;
  return base === 'full' || (base === null && LEGACY.includes(id));
};
// 7855689 的舊規則（pluginsTiered 沒設且 pluginBase 為 full／minimal 時的逐格基準）
const old = (explicit, v, base) => (explicit ? v === true : typeof v === 'boolean' ? v : base === 'full');
const seOf = (id, v, tiered, base, claude) => ({
  ...(base === undefined ? {} : { pluginBase: base }), ...(tiered ? { pluginsTiered: true } : {}),
  plugins: v === undefined ? {} : { [id]: v }, agents: { claude: { enabled: claude }, codex: { enabled: !claude } },
});
const fake = (id, tier) => ({ id, name: id, icon: 'puzzle', version: '1.0.0', desc: '', features: [], defaultOn: false, explicit: tier === 'optional', api: [], agents: ['claude'], contributes: {}, claude: null, ...(tier ? { tier } : {}) });

test('AC6.2 三級開關真值表前後端、packOn、quota／remote 逐格一致', () => {
  let cells = 0;
  const vals = [true, false, undefined];
  for (const tiered of [false, true]) for (const base of ['full', 'minimal', null]) for (const claude of [true, false]) {
    for (const id of ['feedback', 'zeta']) for (const tier of ['recommended', 'optional', 'core', undefined]) for (const v of vals) {
      const m = fake(id, tier); const se = seOf(id, v, tiered, base, claude);
      const info = [{ id, ...(tier ? { tier } : {}), explicit: m.explicit, contributes: {} }];
      const exp = want(tier, id, v, tiered, base);
      const tag = `${tier} ${id} v=${v} tiered=${tiered} base=${base} claude=${claude}`;
      assert.equal(registry.switch(se, m), exp, 'backend switch ' + tag);
      assert.equal(plugins.switchOn(se, m), exp, 'switchOn ' + tag);
      assert.equal(fe.switchOf(info, se, id), exp, 'front switchOf ' + tag);
      assert.equal(registry.active(se, m, 'claude'), exp && claude, 'active ' + tag);
      assert.equal(registry.active(se, m), exp && claude, 'active（不看分頁）' + tag);
      if (tier === undefined) assert.equal(packs.packOn(se, id), exp, 'packOn ' + tag);
      if (!tiered && base !== null && tier !== 'core' && tier !== undefined) assert.equal(exp, old(tier === 'optional', v, base), '舊規則逐格相同 ' + tag);
      cells++;
    }
  }
  assert.ok(cells >= 2 * 3 * 2 * 2 * 4 * 3, '格數');
  // quota、remote：只認 === true（'true'、1、null、未設都關，含 pluginsTiered 與 pluginBase:full）
  for (const id of ['quota', 'remote']) {
    const en = id === 'quota' ? quota.enabled : remote.enabled;
    for (const tiered of [false, true]) for (const base of ['full', 'minimal', null]) for (const claude of [true, false]) for (const v of [true, false, 'true', 1, null, undefined]) {
      const se = seOf(id, v, tiered, base, claude); const exp = v === true;
      const tag = `${id} v=${String(v)} tiered=${tiered} base=${base}`;
      assert.equal(en(se), exp, 'enabled ' + tag);
      assert.equal(registry.switch(se, id), exp, 'registry.switch ' + tag);
      assert.equal(registry.active(se, id), exp, 'registry.active（quota、remote 宣告的 agent 至少一個啟用）' + tag);
      assert.equal(fe.switchOf(registry.info(), se, id), exp, 'front ' + tag);
    }
  }
  // 核心級：plugins[id]=false 照樣開，而且設定物件沒被改寫
  const se = seOf('zeta', false, false, 'minimal', true); const before = JSON.stringify(se);
  assert.equal(registry.switch(se, fake('zeta', 'core')), true);
  assert.equal(JSON.stringify(se), before, '設定檔的 false 沒被改寫');
  // 12 包真實 manifest：recommended 的 10 包在 pluginsTiered 時開，optional 的 quota、remote 關
  const t = seOf('x', undefined, true, 'minimal', true);
  assert.deepEqual(IDS.filter((id) => !registry.switch(t, id)), ['quota', 'remote']);
  // pluginBase null 的例外格：只有 feedback 開
  const n = seOf('x', undefined, false, null, true);
  assert.deepEqual(IDS.filter((id) => registry.switch(n, id)), ['feedback']);
  assert.deepEqual(IDS.filter((id) => fe.switchOf(registry.info(), n, id)), ['feedback']);
  // 前端資料到達前：一律當 explicit
  assert.equal(fe.switchOf(null, seOf('notes', undefined, true, 'full', true), 'notes'), false);
  assert.equal(fe.switchOf(null, seOf('notes', true, true, 'full', true), 'notes'), true);
});

test('AC6.6 使用者包宣告 tier 被拒、installedManifests 不帶 tier', async () => {
  assert.ok(packs.PACK_FORBIDDEN.some((f) => f.key === 'tier'), 'PACK_FORBIDDEN 含 tier');
  const dir = path.join(ROOT, 'src', 'tier-pack');
  fs.mkdirSync(dir, { recursive: true });
  const mk = (extra) => fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ id: 'tier-pack', name: '階級包', version: '1.0.0', desc: '測試用', ...extra }));
  fs.writeFileSync(path.join(dir, 'actions.json'), JSON.stringify([{ id: 'hi', name: '嗨', text: '嗨', group: '範例' }]));
  mk({ tier: 'core' });
  const r = await packs.validatePack(dir);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('tier')), r.errors.join('；'));
  await assert.rejects(packs.installPack(dir, { confirm: true }), /tier/);
  assert.ok(!fs.existsSync(path.join(packs.PACKS_DIR, 'tier-pack')), '沒有寫入任何東西');
  // 沒有 tier 的包可安裝；installedManifests 不帶 tier，開關照「明確布林＋pluginBase 退路」
  mk({});
  await packs.installPack(dir, { confirm: true });
  plugins.reload();
  const im = packs.installedManifests().find((m) => m.id === 'tier-pack');
  assert.ok(im && !('tier' in im), 'installedManifests 沒有 tier 鍵');
  assert.equal(registry.switch(seOf('tier-pack', undefined, true, 'minimal', true), 'tier-pack'), false, 'pluginsTiered 設了仍照舊規則：minimal 關');
  assert.equal(registry.switch(seOf('tier-pack', undefined, true, 'full', true), 'tier-pack'), true);
  assert.equal(registry.switch(seOf('tier-pack', false, true, 'full', true), 'tier-pack'), false);
});
