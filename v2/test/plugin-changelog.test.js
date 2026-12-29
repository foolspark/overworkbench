// 每包插件的 CHANGELOG.md 最新一版要等於 plugin.json 的版號（App 端與 Claude 端各一段），升版忘了寫紀錄就擋下來
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { noCommit } from './history-skip.js';
import { FEATURES_ROOT, MARKETPLACE_ROOT } from '../core/plugin-roots.js';

// list() 會併入 cc-client/packs 的使用者包（T-011）：這支只看內建，CC_HOME 指到拋棄式資料夾，不讀真的 ~/.claude
process.env.CC_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-chlog-'));
const { list: allList } = await import('../core/plugins.js');
const list = () => allList().filter((m) => !m.user);

// 取某個「## 標題」段落底下第一個「### x.y.z」
const topVersion = (md, head) => {
  const sec = md.split(/^## /m).find((s) => s.startsWith(head));
  const m = sec && sec.match(/^### (\d+\.\d+\.\d+)/m);
  return m ? m[1] : null;
};

for (const m of list()) {
  test(`插件 ${m.id} 的 CHANGELOG 與版號一致`, () => {
    const f = path.join(FEATURES_ROOT, m.id, 'CHANGELOG.md');
    assert.ok(fs.existsSync(f), `缺 ${m.id}/CHANGELOG.md`);
    const md = fs.readFileSync(f, 'utf8');
    assert.equal(topVersion(md, 'App 端'), m.version, `${m.id} App 端最新紀錄不是 ${m.version}`);
    if (m.claude) assert.equal(topVersion(md, `Claude 端（${m.claude.plugin}）`), m.claude.version, `${m.id} Claude 端最新紀錄不是 ${m.claude.version}`);
  });
}

// ── T-011：改到 manifest 的插件都要升 App 端版號並補 CHANGELOG；package.json 每段交付都升版 ──
const { readManifests, lockErrors, LOCK_FILE, PLUGINS_DIR } = await import('./plugin-lock.js');
const BASE = { devflow: '1.0.1', feedback: '1.0.0', grill: '1.1.0', handoff: '1.0.2', knowledge: '1.0.1', notes: '1.2.0', quota: '0.2.0', remote: '0.1.0', spec: '1.3.1', tabcolor: '1.0.0', themes: '1.0.0', vibe: '1.0.0' };
const CLAUDE_BASE = { devflow: '1.0.0', grill: '1.0.0', handoff: '1.0.7', knowledge: '1.0.0' };
const gt = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

test('AC13.2 改到 manifest 的插件都升版並補 CHANGELOG', () => {
  const ms = readManifests();
  for (const [id, v] of Object.entries(BASE)) {
    assert.ok(gt(ms[id].version, v), `${id} 的 App 端版號 ${ms[id].version} 要比基準 ${v} 新`);
    assert.equal(topVersion(fs.readFileSync(path.join(PLUGINS_DIR, id, 'CHANGELOG.md'), 'utf8'), 'App 端'), ms[id].version, `${id} 的 CHANGELOG App 端最上面一段`);
  }
  // T-011 沒改 hook、Claude 端維持基準版；之後改 hook 會升版（例 handoff 1.0.8 的結案證據鏈檢查），所以只檢查不比基準舊
  for (const [id, v] of Object.entries(CLAUDE_BASE)) { const cur = JSON.parse(fs.readFileSync(path.join(MARKETPLACE_ROOT, id, 'claude', '.claude-plugin', 'plugin.json'), 'utf8')).version; assert.ok(!gt(v, cur), `${id} 的 Claude 端版號 ${cur} 比 T-011 基準 ${v} 舊`); }
  assert.deepEqual(lockErrors(ms, JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'))), [], '每包內容與鎖檔一致（改了 manifest 就升版重產鎖檔）');
});

// 每段交付的 package.json 版號（A＝S4、B＝S9、C＝S12 收尾時升）；必須逐段變新，目前的版號不能比最後一段舊
const SEGMENTS = [['基準', '0.13.2'], ['A', '0.13.3'], ['B', '0.13.4'], ['C', '0.14.0']];
test('AC13.3 每段交付都升 App 版號', () => {
  const v = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
  for (let i = 1; i < SEGMENTS.length; i++) assert.ok(gt(SEGMENTS[i][1], SEGMENTS[i - 1][1]), `${SEGMENTS[i][0]} 段要比 ${SEGMENTS[i - 1][0]} 新`);
  assert.ok(gt(v, '0.13.2'), `package.json ${v} 要比基準 0.13.2 新`);
  assert.ok(!gt(SEGMENTS.at(-1)[1], v), `package.json ${v} 不能比最後交付的 ${SEGMENTS.at(-1)[1]} 舊`);
  const lock = JSON.parse(fs.readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'));
  assert.equal(lock.version, v); assert.equal(lock.packages[''].version, v);
});

test('AC13.4 改 manifest 沒升版時檢查失敗', () => {
  const ms = readManifests();
  const lock = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
  // 暫存副本：改掉 knowledge 的 contributes、版號不動
  const copy = structuredClone(ms);
  copy.knowledge.contributes = { ...copy.knowledge.contributes, menu: [...copy.knowledge.contributes.menu, 'new-entry'] };
  const errs = lockErrors(copy, lock);
  assert.equal(errs.length, 1); assert.match(errs[0], /^knowledge：/); assert.match(errs[0], /版號/);
  copy.knowledge.version = '9.9.9'; // 升了版就過
  assert.deepEqual(lockErrors(copy, lock), []);
});

// ── T-028 S8：handoff 兩包版號與文字收尾 ──
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const section = (md, head, ver) => { const sec = md.split(/^## /m).find((s) => s.startsWith(head)) || ''; const part = sec.split(/^### /m).find((s) => s.startsWith(`${ver} — `)); return part || ''; };

test('AC13.1 cc-handoff 升到 1.0.14 以上並補 CHANGELOG（1.0.13 已被 11e2982 佔用）', () => {
  const v = readJson(path.join(MARKETPLACE_ROOT, 'handoff', 'claude', '.claude-plugin', 'plugin.json')).version.split('.').map(Number);
  assert.ok(v[0] > 1 || (v[0] === 1 && (v[1] > 0 || v[2] >= 14)), `cc-handoff 至少 1.0.14，現在 ${v.join('.')}`);
  const body = section(fs.readFileSync(path.join(PLUGINS_DIR, 'handoff', 'CHANGELOG.md'), 'utf8'), 'Claude 端', '1.0.14');
  for (const k of ['missed', '報告守門', '主題', '目前', 'resume']) assert.ok(body.includes(k), `1.0.14 段落缺「${k}」`);
});

test('AC13.2 App 端 handoff 升到 1.4.0 以上並更新 manifest 文字', () => {
  const m = readJson(path.join(FEATURES_ROOT, 'handoff', 'plugin.json'));
  assert.ok(m.version.split('.').map(Number)[1] >= 4, `App 端 handoff 至少 1.4.0，現在 ${m.version}`);
  const text = JSON.stringify([m.features, m.claude.provides]);
  for (const k of ['主題', '目前', '三段', '寫入時間', '本輪未更新']) assert.ok(text.includes(k), `features／provides 缺「${k}」`);
  const body = section(fs.readFileSync(path.join(PLUGINS_DIR, 'handoff', 'CHANGELOG.md'), 'utf8'), 'App 端', '1.4.0');
  assert.ok(body.length > 20, 'CHANGELOG 缺 1.4.0 段落');
});

test('AC13.3 只升 handoff 兩個插件的版號，其他版號不動', { skip: noCommit('cb36156') }, () => {
  // 讀 AC13.3 那一筆（cb36156）而非工作樹：之後正常升版不算違反（CC-134）
  const at = (rel) => JSON.parse(execFileSync('git', ['show', 'cb36156:' + rel], { cwd: path.resolve(import.meta.dirname, '..', '..'), encoding: 'utf8' }));
  assert.equal(at('package.json').version, '0.19.0');
  assert.equal(at('features/spec/plugin.json').version, '1.7.0');
  assert.equal(at('features/devflow/plugin.json').version, '1.0.3');
});

// ── T-037 S6：Claude 端 cc-handoff 升 1.0.18，App 端 1.5.0 不動 ──
test('AC5.1 Claude 端 cc-handoff 升 1.0.18 且 App 端 1.5.0 起不動 Claude 端', () => {
  assert.equal(readJson(path.join(MARKETPLACE_ROOT, 'handoff', 'claude', '.claude-plugin', 'plugin.json')).version, '1.0.18');
  assert.equal(readJson(path.join(FEATURES_ROOT, 'handoff', 'plugin.json')).version, '1.6.0'); // T-038 S8 因 tier 升 minor（原 1.5.0）
  const md = fs.readFileSync(path.join(PLUGINS_DIR, 'handoff', 'CHANGELOG.md'), 'utf8');
  assert.equal(topVersion(md, 'Claude 端（cc-handoff）'), '1.0.18');
  assert.ok(section(md, 'Claude 端（cc-handoff）', '1.0.18').includes('indentOf'), '1.0.18 段落要提到 indentOf');
  assert.deepEqual(lockErrors(readManifests(), JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'))), [], 'manifest-lock 與內容一致');
});

test('AC5.2 已裝 1.0.17 判為過期、1.0.18 不判過期', async () => {
  const m = allList().find((x) => x.id === 'handoff');
  assert.ok(gt(m.claude.version, '1.0.17'), '新版號大於 1.0.17');
  const { claudeStatus } = await import('../core/plugins.js');
  const st = (version) => claudeStatus({ listInstalled: async () => [{ id: m.claude.pluginId, enabled: true, version }], commands: [] }).then((r) => r.handoff);
  assert.equal((await st('1.0.17')).outdated, true);
  assert.equal((await st('1.0.18')).outdated, false);
});
