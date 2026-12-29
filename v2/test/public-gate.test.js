// T-017 公開閘門：掃描器（tools/public-gate/scan.mjs）與白名單資料檔。
// 違規 fixture 一律在執行期組字串、寫進 os.tmpdir()（D25），這支檔本身不能有違規字面值；
// 身分字串在執行期從 tools/public-gate/rewrite.json 的 from 讀取（D16、D34）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { cloneSkipReason, makeGateClone, NESTED_ENV } from './public-gate-clone.js';
import { allTests, ALL_TRIGGERS } from '../../tools/test.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GATE = path.join(REPO, 'tools', 'public-gate');
const REWRITE = path.join(GATE, 'rewrite.json');
const loadScan = () => import(pathToFileURL(path.join(GATE, 'scan.mjs')).href);
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

function tmpDir(t, prefix = 'pg-') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}
function writeLines(dir, name, lines) {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), lines.join('\n') + '\n');
}
const at = (findings, file, line) => findings.filter((f) => f.file === file && f.line === line);

// 執行期組出的違規字串（追蹤檔裡不出現完整字面值）
const BS = '\\';
const winHome = (name) => ['C:', 'Users', name, 'proj'].join(BS);
const nixHome = (root, name) => ['', root, name, 'proj'].join('/');
const FREE_MAIL = 'gm' + 'ail' + '.' + 'com';
const freeMail = (local) => local + '@' + FREE_MAIL;
const ghToken = () => 'gh' + 'p_' + 'Ab1'.repeat(12);
const awsKey = () => 'AK' + 'IA' + 'QWERTYUIOPASDFGH';
const pemHead = () => ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ');

test('AC1.7 隱私規則抓家目錄、email、token、私鑰且不能豁免', async (t) => {
  const { scan } = await loadScan();
  const dir = tmpDir(t);
  const mark = ' // brand-ok(mallory) public-ok(mallory) public-ok(' + FREE_MAIL + ')：試圖豁免';
  writeLines(dir, 'fixture.txt', [
    `const a = '${winHome('mallory')}';${mark}`,
    `const b = '${nixHome('home', 'mallory')}';${mark}`,
    `const c = '${freeMail('me')}';${mark}`,
    `const d = '${ghToken()}';${mark}`,
    `const e = '${awsKey()}';${mark}`,
    `${pemHead()}${mark}`,
    `const f = '${winHome('Alice')}';`,
    `const g = '${nixHome('Users', 'rex')}';`,
  ]);
  const r = scan({ root: dir, profile: 'repo' });
  for (let ln = 1; ln <= 6; ln++) {
    const hits = at(r.findings, 'fixture.txt', ln);
    assert.ok(hits.length >= 1 && hits.every((f) => f.rule === 'privacy'), `第 ${ln} 行應命中隱私規則：${JSON.stringify(hits)}`);
  }
  assert.equal(new Set(r.findings.filter((f) => f.line <= 6).map((f) => f.line)).size, 6);
  assert.deepEqual(at(r.findings, 'fixture.txt', 7), [], '佔位使用者 Alice 應放行');
  assert.deepEqual(at(r.findings, 'fixture.txt', 8), [], '佔位使用者 rex 應放行');
  const { formatFinding } = await loadScan();
  assert.match(formatFinding(r.findings[0]), /^fixture\.txt:1 /);
});

test('AC1.8 email 依網域比對並套用保留網域放行', async (t) => {
  const { scan } = await loadScan();
  const dir = tmpDir(t);
  writeLines(dir, 'mail.txt', [
    'remote = git' + '@github.com:a/b.git',
    'from noreply' + '@github.com',
    'to user' + '@evil.example',
    'author i' + '@izs.me',
    'contact ' + freeMail('x'),
  ]);
  const r = scan({ root: dir, profile: 'public' });
  for (let ln = 1; ln <= 4; ln++) assert.deepEqual(at(r.findings, 'mail.txt', ln), [], `第 ${ln} 行應放行`);
  const hit = at(r.findings, 'mail.txt', 5);
  assert.equal(hit.length, 1, JSON.stringify(hit));
  assert.equal(hit[0].rule, 'privacy');
});

test('AC1.10 私人詞檔缺席時 npm test 略過、存在時命中且不回顯', async (t) => {
  const { scan, formatFinding } = await loadScan();
  const dir = tmpDir(t);
  const word = 'zq' + 'privword' + 'xk';
  writeLines(dir, 'notes.md', ['第一行沒事', `這行提到 ${word.toUpperCase()} 這個詞`, '結尾']);

  // (a) 詞檔不存在：不失敗，註明略過
  const missing = path.join(dir, 'no-such-dir', 'public-gate-private.txt');
  const a = scan({ root: dir, profile: 'repo', privateWordsFile: missing });
  assert.deepEqual(a.findings, []);
  assert.ok(a.notes.includes('略過私人詞規則：沒有詞檔'), JSON.stringify(a.notes));
  t.diagnostic('略過私人詞規則：沒有詞檔');

  // (b) 詞檔存在：命中 file:line，報告不出現該詞
  const words = path.join(tmpDir(t, 'pgw-'), 'public-gate-private.txt');
  fs.writeFileSync(words, `# 註解行\n\n${word}\n`);
  const b = scan({ root: dir, profile: 'repo', privateWordsFile: words });
  assert.equal(b.findings.length, 1, JSON.stringify(b.findings));
  assert.equal(b.findings[0].file, 'notes.md');
  assert.equal(b.findings[0].line, 2);
  assert.equal(b.findings[0].rule, 'privacy');
  const report = JSON.stringify(b) + b.findings.map(formatFinding).join('\n');
  assert.ok(!report.toLowerCase().includes(word), '報告不可回顯私人詞');
});

test('AC3.1 白名單與品牌字典結構完整且每筆網域註明用途', () => {
  const allow = readJson(path.join(GATE, 'allowlist.json'));
  const brands = readJson(path.join(GATE, 'brands.json'));
  const nonEmpty = (s) => typeof s === 'string' && s.trim() !== '';

  for (const d of allow.domains) assert.ok(nonEmpty(d.domain) && nonEmpty(d.purpose), `網域缺用途：${JSON.stringify(d)}`);
  for (const b of allow.brands) assert.ok(nonEmpty(b.name) && nonEmpty(b.purpose), `品牌缺用途：${JSON.stringify(b)}`);
  for (const d of allow.emailDomains) assert.ok(nonEmpty(d.domain) && nonEmpty(d.purpose), `email 網域缺用途：${JSON.stringify(d)}`);

  const domains = new Set(allow.domains.map((d) => d.domain));
  for (const d of ['www.w3.org', 'lucide.dev', 'lucide-animated.com', 'ultralab.tw', 'unpkg.com', 'claude.ai', 'chatgpt.com',
    'api.anthropic.com', 'code.claude.com', 'tailscale.com', 'cli.github.com', 'nodejs.org', 'git-scm.com', 'gitlab.com',
    'bitbucket.org', 'github.com', 'portaly.cc', 'ko-fi.com']) assert.ok(domains.has(d), `網域白名單缺 ${d}`);

  const mailDomains = new Set(allow.emailDomains.map((d) => d.domain));
  for (const d of ['github.com', 'example.com', 'izs.me']) assert.ok(mailDomains.has(d), `emailDomains 缺 ${d}`);

  for (const u of ['Alice', 'rex', 'A B', 'x', 'user', '...']) assert.ok(allow.placeholderUsers.includes(u), `placeholderUsers 缺 ${u}`);
  assert.ok(Array.isArray(allow.tlds) && allow.tlds.length > 0 && allow.tlds.every(nonEmpty));

  const dict = new Set(brands.brands.map((b) => b.name));
  const allowed = new Set(allow.brands.map((b) => b.name));
  // Ko-fi 已上線為海外贊助頁，從擋下改成放行
  const blocked = ['Pay' + 'Pal', 'Pat' + 'reon', 'Open ' + 'Collective', 'Buy Me a ' + 'Coffee', 'Str' + 'ipe', 'EC' + 'Pay'];
  const pass = ['Claude', 'Codex', 'Gemini', 'Google', 'Microsoft', 'Apple', 'OpenAI', 'ChatGPT', 'GitHub', 'Electron', 'npm',
    'Portaly', 'Ko-fi', 'LINE Pay', 'foolspark', 'overworkbench'];
  for (const b of [...blocked, ...pass]) assert.ok(dict.has(b), `brands.json 缺 ${b}`);
  for (const b of pass) assert.ok(allowed.has(b), `放行品牌缺 ${b}`);
  for (const b of blocked) assert.ok(!allowed.has(b), `${b} 不該被放行`);
  for (const b of allowed) assert.ok(dict.has(b), `放行品牌 ${b} 不在字典裡`);
  assert.deepEqual(brands.brands.filter((b) => !allowed.has(b.name)).map((b) => b.name).sort(), [...blocked].sort(),
    '擋下的品牌只能是 R3 列的七個去掉已上線的 Ko-fi');
  assert.ok(brands.brands.find((b) => b.name === 'EC' + 'Pay').aliases.includes('綠' + '界'));
});

test('AC3.4 身分規則只在 public profile 擋且每行最多 1 筆', async (t) => {
  if (!fs.existsSync(REWRITE)) return t.skip('沒有 tools/public-gate/rewrite.json（公開樹），身分規則無從測試');
  const { scan } = await loadScan();
  const froms = readJson(REWRITE).map((r) => r.from);
  const appId = froms.find((s) => s.includes('.') && !s.includes('/'));
  const ownerRepo = froms.find((s) => s.includes('/'));
  assert.ok(appId && ownerRepo, 'rewrite.json 應有 appId 和 owner/repo 兩種形式');

  const dir = tmpDir(t);
  writeLines(dir, 'id.txt', [`appId ${appId} repo ${ownerRepo}`, 'contact ' + freeMail('x')]);

  const repo = scan({ root: dir, profile: 'repo' });
  assert.deepEqual(at(repo.findings, 'id.txt', 1), [], 'repo profile 載入過渡白名單，不擋身分');

  const pub = scan({ root: dir, profile: 'public' });
  const hits = at(pub.findings, 'id.txt', 1);
  assert.equal(hits.length, 1, JSON.stringify(hits));
  assert.equal(hits[0].rule, 'identity');

  // 沒有 rewrite.json：身分規則略過並註明，其他規則照跑
  const gate2 = tmpDir(t, 'pgg-');
  for (const f of ['allowlist.json', 'brands.json']) fs.copyFileSync(path.join(GATE, f), path.join(gate2, f));
  const noRw = scan({ root: dir, profile: 'public', gateDir: gate2 });
  assert.deepEqual(noRw.findings.filter((f) => f.rule === 'identity'), []);
  assert.ok(noRw.notes.some((n) => n.startsWith('略過身分規則')), JSON.stringify(noRw.notes));
  assert.equal(at(noRw.findings, 'id.txt', 2).filter((f) => f.rule === 'privacy').length, 1, '隱私規則照跑');
});

// 執行期組出的品牌／網域違規字串
const PP_NAME = 'Pay' + 'Pal';
const ST_NAME = 'Str' + 'ipe';
// Ko-fi 已上線為海外贊助頁（放行），違規範例改用另一個仍被擋的贊助平台
const KOFI = 'Pat' + 'reon';
const KOFI_URL = 'https://' + KOFI.toLowerCase() + '.com/x';
const KOFI_HOST = KOFI.toLowerCase() + '.com';

test('AC1.9 package-lock.json 與字典檔只跑隱私規則', async (t) => {
  const { scan } = await loadScan();
  const lockLines = ['{', '  "resolved": "https://www.' + 'pat' + 'reon' + '.com/x",', '  "note": "Open ' + 'Collective funding"'];
  const d1 = tmpDir(t);
  writeLines(d1, 'package-lock.json', lockLines);
  assert.deepEqual(scan({ root: d1, profile: 'public' }).findings, []);

  const d2 = tmpDir(t);
  writeLines(d2, 'package-lock.json', [...lockLines, '  "author": "' + freeMail('x') + '"']);
  const r2 = scan({ root: d2, profile: 'public' });
  assert.equal(r2.findings.length, 1, JSON.stringify(r2.findings));
  assert.equal(r2.findings[0].rule, 'privacy');
  assert.equal(r2.findings[0].file, 'package-lock.json');

  const d3 = tmpDir(t);
  writeLines(d3, 'tools/public-gate/brands.json', ['{ "name": "' + PP_NAME + '", "see": "' + KOFI_URL + '" }']);
  writeLines(d3, 'tools/public-gate/allowlist.json', ['{ "domain": "' + KOFI_HOST + '" }']);
  assert.deepEqual(scan({ root: d3, profile: 'public' }).findings, []);

  // 對照：同樣內容放在一般檔案就會命中
  const d4 = tmpDir(t);
  writeLines(d4, 'other.json', ['{ "name": "' + PP_NAME + '", "see": "' + KOFI_URL + '" }']);
  assert.deepEqual(scan({ root: d4, profile: 'public' }).findings.map((f) => f.rule).sort(), ['brand', 'url']);
});

test('AC3.2 品牌比對不分大小寫、要求單字邊界、網址片段不重算', async (t) => {
  const { scan } = await loadScan();
  const dir = tmpDir(t);
  writeLines(dir, 'brands.txt', [
    PP_NAME,
    PP_NAME.toLowerCase(),
    'Claude and Portaly and LINE Pay',
    'stripes are not ' + 'Stri' + 'pe'.slice(0, 0) + 'ped',
    'https://portaly.cc/x',
    'see ' + KOFI_URL + ' only',
  ]);
  writeLines(dir, 'stripes.txt', ['stripes ' + ST_NAME.toLowerCase() + 's']);
  const r = scan({ root: dir, profile: 'public' });
  const brand = (ln) => at(r.findings, 'brands.txt', ln).filter((f) => f.rule === 'brand');
  assert.equal(brand(1).length, 1, JSON.stringify(r.findings));
  assert.equal(brand(1)[0].target, PP_NAME);
  assert.equal(brand(2).length, 1);
  assert.deepEqual(at(r.findings, 'brands.txt', 3), []);
  assert.deepEqual(at(r.findings, 'brands.txt', 4), [], 'stripes／striped 要求單字邊界');
  assert.deepEqual(at(r.findings, 'brands.txt', 5), []);
  // 網址片段不重算品牌：贊助網址只有 url 規則一筆
  assert.deepEqual(at(r.findings, 'brands.txt', 6).map((f) => f.rule), ['url']);
  assert.deepEqual(r.findings.filter((f) => f.file === 'stripes.txt'), []);
});

test('AC3.3 行內豁免只對指定目標詞生效且隱私不可豁免', async (t) => {
  const { scan, parseExemptions } = await loadScan();
  const dir = tmpDir(t);
  writeLines(dir, 'ex.txt', [
    `${PP_NAME} ${KOFI_URL} // brand-ok(${PP_NAME})：贊助說明引用`,
    `${KOFI_URL} // public-ok(${KOFI_HOST})：fork 範例`,
    `${KOFI} ${KOFI_URL} // brand-ok(${KOFI}) public-ok(${KOFI_HOST})：fork 範例`,
    `${PP_NAME} // brand-ok(${PP_NAME})：`,
    `${PP_NAME} // brand-ok(${ST_NAME})：別的詞`,
    `${freeMail('me')} // public-ok(${FREE_MAIL})：試圖豁免`,
  ]);
  const r = scan({ root: dir, profile: 'public' });
  const hits = (ln) => at(r.findings, 'ex.txt', ln);
  assert.deepEqual(hits(1).map((f) => f.rule), ['url'], JSON.stringify(hits(1)));
  assert.equal(hits(1)[0].target, KOFI_HOST);
  assert.deepEqual(hits(2), []);
  assert.deepEqual(hits(3), []);
  assert.deepEqual(hits(4).map((f) => f.rule), ['brand']);
  assert.deepEqual(hits(5).map((f) => f.rule), ['brand']);
  assert.deepEqual(hits(6).map((f) => f.rule), ['privacy']);
  assert.deepEqual([...parseExemptions('x brand-ok(A) public-ok(b.com)：r')].sort(), ['a', 'b.com']);
  assert.equal(parseExemptions('brand-ok(A)： ').size, 0);
});

test('AC3.5 網址規則的主機判定與保留網域放行', async (t) => {
  const { scan } = await loadScan();
  const dir = tmpDir(t);
  const bad1 = 'evil' + 'github.com';
  const bad2 = 'github.com.' + 'evil' + '.io';
  writeLines(dir, 'u.txt', [
    bad1,
    bad2,
    'api.github.com',
    '127.0.0.1',
    'example.org',
    't.ts.net',
    'http://localhost:3000',
    'http://x',
    'https://user:ghp_secret@github.com/a',
    'https://<名稱>.ts.net',
    'http://<區網 IP>:8080',
    'http://127.0.0.1:<埠>/x',
    'package.json',
    'main.js',
    'README.md',
    'overworkbench.app',
    'evil.example',
    'https://user:pw@' + bad1 + '/a',
  ]);
  const r = scan({ root: dir, profile: 'public' });
  const hit = (ln) => at(r.findings, 'u.txt', ln);
  assert.equal(hit(1).length, 1, JSON.stringify(r.findings));
  assert.equal(hit(1)[0].rule, 'url');
  assert.equal(hit(2).length, 1);
  for (let ln = 3; ln <= 17; ln++) assert.deepEqual(hit(ln), [], `第 ${ln} 行應放行`);
  const u18 = hit(18).filter((f) => f.rule === 'url');
  assert.equal(u18.length, 1);
  assert.equal(u18[0].target, bad1, 'user:pass@ 要取真正的主機');
  assert.equal(r.findings.filter((f) => f.rule === 'url').length, 3);
});

// CC-131：T-031～T-033 的屬性存取（result.ai?.x、result.ai[k]、fn(x.ai)、p.result.ai && …）不算網址；真網址照擋
test('AC3.5b 屬性存取不當成裸網域，真網址照擋', async (t) => {
  const { scan } = await loadScan();
  const dir = tmpDir(t);
  const bad = 'evil' + 'site';
  writeLines(dir, 'p.txt', [
    'const out = result.ai?.status;',
    'assert.ok(!result.ai[k]);',
    'run(p.result.ai);',
    'if (p && p.result.ai && p.result.ai.status) {}',
    'const x = result.ai || {};',
    'this.io.emit(1);',
    'socket.io(server);',
    'cfg.api.com(1)',
    bad + '.ai',
    '見 ' + bad + '.io。',
    'see ' + bad + '.com.',
    '(' + bad + '.com)',
    'curl ' + bad + '.com && echo ok',
    'https://' + bad + '.ai(x)',
  ]);
  const r = scan({ root: dir, profile: 'public' });
  const hit = (ln) => at(r.findings, 'p.txt', ln).filter((f) => f.rule === 'url');
  for (let ln = 1; ln <= 8; ln++) assert.deepEqual(hit(ln), [], `第 ${ln} 行是屬性存取，應放行`);
  for (let ln = 9; ln <= 14; ln++) assert.equal(hit(ln).length, 1, `第 ${ln} 行是真網址，應擋：${JSON.stringify(r.findings)}`);
});

// ---------- S2：私有 repo 就地清理與 npm test 閘門 ----------
// 基準 commit：身分欄位與贊助白名單和它比對（找不到就 skip，公開樹是全新歷史，D16、D24）
const BASE = 'a1d32b9';
const git = (args) => execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const lf = (s) => s.replace(/\r\n/g, '\n');
const readRepo = (p) => lf(fs.readFileSync(path.join(REPO, p), 'utf8'));
function baseReader(t, { needRewrite = false } = {}) {
  if (needRewrite && !fs.existsSync(REWRITE)) { t.skip('缺 tools/public-gate/rewrite.json（公開樹沒有身分來源，D16）'); return null; }
  const why = cloneSkipReason(REPO);
  if (why) { t.skip(why); return null; }
  try { git(['cat-file', '-e', BASE + '^{commit}']); } catch { t.skip(`找不到基準 commit ${BASE}（公開樹是全新歷史，D16）`); return null; }
  return (p) => lf(git(['show', `${BASE}:${p}`]));
}
const PLUGIN_JSONS = ['devflow', 'grill', 'handoff', 'knowledge'].map((id) => `v2/plugins/${id}/claude/.claude-plugin/plugin.json`);
const MARKETPLACE = 'v2/plugins/.claude-plugin/marketplace.json';
const constOf = (src, name) => (src.match(new RegExp(`${name}\\s*=\\s*'([^']+)'`)) || [])[1];

test('AC1.1 私有 repo 身分欄位與基準 commit 一致（單向切換）', (t) => {
  const base = baseReader(t, { needRewrite: true });
  if (!base) return;
  const froms = readJson(REWRITE).map((r) => r.from);
  const isPrivateId = (v) => typeof v === 'string' && froms.some((f) => v.includes(f));
  const fields = [];
  const add = (label, cur, old, identity = true) => fields.push({ label, cur, old, identity });
  add('update.js RELEASE_REPO', constOf(readRepo('v2/core/update.js'), 'RELEASE_REPO'), constOf(base('v2/core/update.js'), 'RELEASE_REPO'));
  add('feedback.js FEEDBACK_REPO', constOf(readRepo('v2/core/feedback.js'), 'FEEDBACK_REPO'), constOf(base('v2/core/feedback.js'), 'FEEDBACK_REPO'));
  add('package.json build.appId', JSON.parse(readRepo('package.json')).build.appId, JSON.parse(base('package.json')).build.appId);
  for (const p of PLUGIN_JSONS) {
    const cur = JSON.parse(readRepo(p)), old = JSON.parse(base(p));
    add(`${p} author`, cur.author?.name, old.author?.name);
    add(`${p} repository`, cur.repository, old.repository);
  }
  add(`${MARKETPLACE} owner`, JSON.parse(readRepo(MARKETPLACE)).owner?.name, JSON.parse(base(MARKETPLACE)).owner?.name);
  for (const f of fields) {
    assert.equal(f.cur, f.old, `${f.label} 要和基準 commit ${BASE} 相同`);
    if (f.identity) assert.ok(isPrivateId(f.cur), `${f.label} 仍是私有 repo 的身分（rewrite.json 的 from）`);
  }
});

// 不比 version：之後正常升版不算改身分（CC-134）
test('B12 package.json 的 name、build.appId、build.productName 與基準 commit 一致', (t) => {
  const base = baseReader(t);
  if (!base) return;
  const pick = (p) => ({ name: p.name, appId: p.build?.appId, productName: p.build?.productName });
  assert.deepEqual(pick(JSON.parse(readRepo('package.json'))), pick(JSON.parse(base('package.json'))));
});

const PP = PP_NAME;
const settingsDonateLine = (src) => src.split('\n').find((l) => l.includes(PP) && l.includes('a.donate.length > 1'));
const withoutExempt = (l) => l.replace(/\s*\/\/\s*(?:brand-ok|public-ok)\(.*$/, '');

test('B14 設定頁贊助說明那行的可見字串與基準 commit 相同', (t) => {
  const base = baseReader(t);
  if (!base) return;
  const cur = settingsDonateLine(readRepo('v2/web/js/ui/settings.js'));
  const old = settingsDonateLine(base('v2/web/js/ui/settings.js'));
  assert.ok(cur && old, '找得到贊助說明那行');
  assert.equal(withoutExempt(cur), withoutExempt(old));
});

test('AC1.11 私有 repo 違規 fixture 就地改用保留網域後 0 筆', async () => {
  const { scan, formatFinding } = await loadScan();
  const files = ['v2/test/remote.test.js', 'v2/test/quota-core.test.js', 'v2/test/donate.test.js', 'v2/core/donate.js', 'v2/web/js/ui/settings.js'];
  const r = scan({ root: REPO, files });
  assert.equal(r.findings.length, 0, r.findings.map(formatFinding).join('\n'));
  // 豁免要指定目標（D13、D21）；donate.js 的 Ko-fi 已放行，不再帶豁免
  assert.doesNotMatch(readRepo('v2/core/donate.js'), /brand-ok|public-ok/, 'donate.js 不需要豁免');
  assert.match(settingsDonateLine(readRepo('v2/web/js/ui/settings.js')), new RegExp(`brand-ok\\(${PP}\\)：贊助說明引用`));
});

test('AC2.1 repo profile 掃全部追蹤檔為 0 筆', async () => {
  assert.ok(allTests(REPO).includes('v2/test/public-gate.test.js'), 'npm test 會跑 public-gate.test.js');
  const { scan, formatFinding } = await loadScan();
  const r = scan({ root: REPO });
  assert.equal(r.findings.length, 0, `公開閘門命中 ${r.findings.length} 筆（profile=${r.profile}）：\n` + r.findings.map(formatFinding).join('\n'));
});

test('AC17.1 新 tools 檔同切片加進 clone paths 與 ALL_TRIGGERS 且公開閘門 0 筆', async () => {
  const runner = fs.readFileSync(path.join(REPO, 'tools', 'test.mjs'), 'utf8');
  const imported = [...runner.matchAll(/from\s+'\.\/([\w.-]+\.mjs)'/g)].map((m) => `tools/${m[1]}`);
  assert.ok(imported.includes('tools/test-layers.mjs'), 'test.mjs 會 import test-layers.mjs');
  const self = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const clonePaths = self.split(/\r?\n/).find((l) => l.trimStart().startsWith('const c = makeGateClone({ repo: REPO, paths:'));
  for (const f of imported) assert.ok(clonePaths.includes(`'${f}'`), `clone paths 要含 ${f}`);
  assert.ok(ALL_TRIGGERS.has('tools/test-layers.mjs'), 'ALL_TRIGGERS 要含 tools/test-layers.mjs');
  const { scan } = await loadScan();
  assert.equal(scan({ root: REPO }).findings.length, 0);
});

test('AC2.2 追蹤檔出現白名單外網址時 npm test 紅燈', (t) => {
  if (process.env[NESTED_ENV]) return t.skip('巢狀 clone 內不再遞迴');
  const why = cloneSkipReason(REPO);
  if (why) return t.skip(why);
  const c = makeGateClone({ repo: REPO, paths: ['v2/test/public-gate.test.js', 'v2/test/public-gate-clone.js', 'tools/public-gate/**', 'tools/test.mjs', 'tools/test-layers.mjs', 'tools/ptyhost-leftovers.mjs', 'tools/features.mjs'] });
  t.after(c.cleanup);
  const file = 'README.md';
  const p = path.join(c.dir, file);
  const body = fs.readFileSync(p, 'utf8').replace(/\n?$/, '\n');
  const evil = 'https://' + 'evil' + 'github.com/x';
  fs.writeFileSync(p, body + 'see ' + evil + '\n');
  const line = body.split('\n').length;
  c.commitAll('test: 加一行白名單外網址');
  const r = c.runNodeTest('v2/test/public-gate.test.js');
  assert.notEqual(r.status, 0, '閘門要讓 node --test 失敗');
  assert.ok(r.out.includes(`${file}:${line} [url]`), `失敗訊息要含 ${file}:${line} [url]：\n${r.out.slice(0, 4000)}`);
});

test('AC2.6 安全底線第 7 條列出公開閘門守門測試', (t) => {
  const items = (md) => {
    const s = md.indexOf('\n## 安全底線\n');
    const e = md.indexOf('\n## ', s + 1);
    return md.slice(s, e).split('\n').filter((l) => /^\d+\. /.test(l));
  };
  const md = readRepo('CLAUDE.md');
  const cur = items(md);
  assert.equal(cur.length, 7, '安全底線剛好 7 條');
  assert.match(cur[6], /^7\. \*\*公開閘門\*\*/);
  assert.ok(cur[6].endsWith('（守門：`v2/test/public-gate.test.js`）'), cur[6]);
  const ev = md.split('\n').find((l) => l.includes('secret-guard'));
  assert.ok(ev && ['使用者層級的 hook', 'hooks:install', '.githooks', '轉發'].every((k) => ev.includes(k)), `secret-guard 說明：${ev}`);
  const base = baseReader(t);
  if (!base) return;
  assert.deepEqual(cur.slice(0, 6), items(base('CLAUDE.md')).slice(0, 6), '第 1～6 條的文字和守門檔和基準 commit 相同');
});

test('AC3.6 贊助連結白名單維持獨立不變', (t) => {
  const gateSrc = fs.readdirSync(GATE).filter((f) => f.endsWith('.mjs')).map((f) => fs.readFileSync(path.join(GATE, f), 'utf8'));
  for (const s of gateSrc) assert.doesNotMatch(s, /from\s+['"][^'"]*donate\.js['"]|import\([^)]*donate\.js/, 'public-gate 不 import donate.js');
  const base = baseReader(t);
  if (!base) return;
  // Portaly 帳號 ID 可正常更換，比對時不看 ID
  const block = (src) => src.split('\n').slice(3, 7).map((l) => l.replace(/portaly\.cc\/[\w-]+\/support/, 'portaly.cc/<ID>/support'));
  const cur = block(readRepo('v2/core/donate.js'));
  const old = block(base('v2/core/donate.js'));
  assert.match(cur[0], /^export const DONATE_LINKS = \[/);
  for (let i = 0; i < old.length; i++) {
    // 第 6 行從 fork 範例註解變成正式的 Ko-fi 項目
    if (i === 2) assert.equal(cur[i], "  { id: 'kofi', label: '海外贊助（Ko-fi）', url: 'https://ko-fi.com/foolspark' },");
    else assert.equal(cur[i], old[i], `DONATE_LINKS 第 ${i + 4} 行不變`);
  }
});
