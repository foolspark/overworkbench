// usage-report CLI、README 資料存放段與使用計數不外送守門（T-034 R9／R10／S8）
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

delete process.env.CC_BOOT_TEST;
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLI = path.join(ROOT, 'tools', 'usage-report.mjs');
const rd = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// CSP meta 整行：取自 a94caf1 的 v2/web/index.html:7（B4 比對基準；測試不呼叫 git）
const CSP_LINE = `  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; connect-src 'self' ws://127.0.0.1:* ws://localhost:*; object-src 'none'; base-uri 'none'">`;

/** 掃原始碼字串，回傳違規清單（空陣列＝乾淨）：import／require 網路模組、http(s):// 外部網址 */
function scanNoEgress(src) {
  const bad = [];
  const mod = '(?:node:)?(?:http|https|net)';
  const pats = [
    [new RegExp(`\\brequire\\s*\\(\\s*['"\`]${mod}['"\`]\\s*\\)`), 'require 網路模組'],
    [new RegExp(`\\bimport\\s*\\(\\s*['"\`]${mod}['"\`]\\s*\\)`), 'import() 網路模組'],
    [new RegExp(`\\bfrom\\s*['"\`]${mod}['"\`]`), 'import from 網路模組'],
    [new RegExp(`\\bimport\\s*['"\`]${mod}['"\`]`), 'import 網路模組'],
    [/https?:\/\//i, '外部網址 http(s)://'],
  ];
  for (const [re, label] of pats) { const m = re.exec(src); if (m) bad.push(`${label}：${m[0]}`); }
  return bad;
}

const mkHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-usage-report-'));
const dataOf = (home) => path.join(home, 'cc-client');
function writeUsage(home, counts) {
  fs.mkdirSync(dataOf(home), { recursive: true });
  fs.writeFileSync(path.join(dataOf(home), 'usage.json'), JSON.stringify({ v: 1, counts }));
}
const run = (home, ...args) => spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, CC_HOME: home }, encoding: 'utf8' });

test('AC9.1 usage-report 依次數排序並可匯出 JSON，README 寫明計數檔位置與含 .bak 的刪除方式', () => {
  const home = mkHome();
  const counts = {
    'kb.open': { count: 5, last: '2026-12-01' },
    'spec.open': { count: 9, last: '2026-12-20' },
    action: { count: 1, last: '2026-11-30' },
  };
  writeUsage(home, counts);
  const r = run(home);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split(/\r?\n/).filter(Boolean);
  assert.deepEqual(lines[0].split(/\s+/), ['id', 'count', 'last']);
  assert.equal(lines.length, 4);
  assert.deepEqual(lines.slice(1).map((l) => l.split(/\s+/)), [['spec.open', '9', '2026-12-20'], ['kb.open', '5', '2026-12-01'], ['action', '1', '2026-11-30']]);
  const j = run(home, '--json');
  assert.equal(j.status, 0, j.stderr);
  assert.deepEqual(JSON.parse(j.stdout), { v: 1, counts });

  const readme = rd('README.md');
  const sec = readme.slice(readme.indexOf('## 資料存放'));
  const body = sec.slice(0, sec.indexOf('\n## ', 5) < 0 ? undefined : sec.indexOf('\n## ', 5));
  for (const s of ['cc-client/usage.json', '只存本機', '不外送', 'usage-report.mjs --clear', 'usage.json.bak']) assert.ok(body.includes(s), `README 資料存放段缺「${s}」`);
  fs.rmSync(home, { recursive: true, force: true });
});

test('AC9.2 CLI 清除後 flush 不寫回舊計數，缺檔與未知參數處理正確', async () => {
  const { createUsage } = await import('../core/usage.js');
  const home = mkHome();
  writeUsage(home, { 'spec.open': { count: 5, last: '2026-12-01' } });
  const u = createUsage({ dataDir: dataOf(home), flushMs: 1e9 });
  u.add(['kb.open', 'kb.open']);
  const c = run(home, '--clear');
  assert.equal(c.status, 0, c.stderr);
  const file = path.join(dataOf(home), 'usage.json');
  assert.ok(fs.existsSync(file));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { v: 1, counts: {} });
  await u.flush();
  u.stop();
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(after.counts), ['kb.open']);
  assert.equal(after.counts['kb.open'].count, 2);

  const empty = mkHome();
  const r = run(empty);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.split(/\r?\n/).filter(Boolean).map((l) => l.split(/\s+/)), [['id', 'count', 'last']]);
  const b = run(empty, '--bogus');
  assert.equal(b.status, 2);
  assert.match(b.stderr + b.stdout, /usage-report/);
  for (const d of [home, empty]) fs.rmSync(d, { recursive: true, force: true });
});

test('AC10.1 使用計數不外送守門，CSP 和寫死的基準常數相同', () => {
  const usage = rd('v2/core/usage.js');
  const track = rd('v2/web/js/track.js');
  const misc = rd('v2/server/routes/misc.js');
  const a = misc.indexOf("app.post('/api/usage'");
  const b = misc.indexOf("app.post('/api/shutdown'");
  assert.ok(a > 0 && b > a, '找不到 misc.js 的 /api/usage 區段');
  assert.deepEqual(scanNoEgress(usage), [], 'usage.js');
  assert.deepEqual(scanNoEgress(track), [], 'track.js');
  assert.deepEqual(scanNoEgress(misc.slice(a, b)), [], 'misc.js /api/usage 區段');
  assert.deepEqual(scanNoEgress(rd('tools/usage-report.mjs')), [], 'usage-report.mjs');
  const targets = [...track.matchAll(/\b(?:get|post|put|delete|fetch)\s*\(\s*(['"`])([^'"`]*)\1/g)].map((m) => m[2]);
  assert.ok(targets.length >= 1, 'track.js 找不到送出目標');
  for (const t of targets) assert.ok(t.startsWith('/api/usage'), `track.js 送出目標 ${t}`);
  const line = rd('v2/web/index.html').split(/\r?\n/).find((l) => l.includes('Content-Security-Policy'));
  assert.equal(line, CSP_LINE);
});

test('AC10.2 不外送守門確實抓得到 import 網路模組與外部網址', () => {
  for (const s of ["const h = require('https');", "import net from 'node:net';", "fetch('https://example.invalid/x')"]) {
    const v = scanNoEgress(s);
    assert.ok(v.length > 0, s);
    assert.match(v[0], /https|net|網路|網址/);
  }
  assert.deepEqual(scanNoEgress("import fs from 'node:fs';\nfetch('/api/usage');"), []);
});
