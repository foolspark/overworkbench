// T-013 R10：新生的 CLAUDE.md。守章節結構、安全底線（剛好 7 條、每條附存在且列在 npm test 的守門測試）、
// 反引號裡的 repo 路徑都存在、信任時間照程式寫兩段、舊「改之前先讀」的不變量都移進模組宣告、舊鐵律 1、2、4 進架構不變量
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, loadDecls } from '../../tools/features.mjs';
import { allTests } from '../../tools/test.mjs';

const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8').replace(/\r\n/g, '\n');
/** 「## 標題」那一節的內文（到下一個 ## 為止）；沒有回 null */
export function section(md, title) {
  const m = new RegExp(`^## ${title}[^\\n]*\\n`, 'm').exec(md);
  if (!m) return null;
  const rest = md.slice(m.index + m[0].length), j = rest.search(/^## /m);
  return j < 0 ? rest : rest.slice(0, j);
}
const items = (sec) => (sec || '').split('\n').filter((l) => /^\d+\.\s|^- /.test(l));
/** 安全底線的檢查：每條列尾「（守門：`…`）」，反引號裡的測試檔要存在、npm test 會跑。回 { count, errors } */
export function safetyErrors(md, { root = REPO, tests = allTests(root) } = {}) {
  const listed = new Set(tests), errors = [];
  const rows = items(section(md, '安全底線'));
  rows.forEach((l, i) => {
    const m = /（守門：(.+)）\s*$/.exec(l);
    if (!m) { errors.push(`第 ${i + 1} 條沒有「（守門：…）」`); return; }
    const files = [...m[1].matchAll(/`([^`]+)`/g)].map((x) => x[1]);
    if (!files.length) errors.push(`第 ${i + 1} 條的守門沒有測試檔`);
    for (const f of files) {
      if (!fs.existsSync(path.join(root, f))) errors.push(`第 ${i + 1} 條的 ${f} 不存在`);
      else if (!listed.has(f)) errors.push(`第 ${i + 1} 條的 ${f} npm test 不會跑`);
    }
  });
  return { count: rows.length, rows, errors };
}
const REPO_PATH = /^(?:v2|docs|tools|electron|bin|examples|\.github)\/[^\s<>*{}]+$|^(?:package\.json|README\.md|CLAUDE\.md|CONTEXT\.md|安裝\.cmd)$/;

test('AC10.1 新 CLAUDE.md 具備新結構與附守門測試的安全底線', () => {
  const md = read('CLAUDE.md');
  for (const t of ['安全底線', '模組宣告', '架構不變量', '生效方式', '驗證', '拿證據的方法', '版號與發布']) assert.ok(section(md, t) !== null, `有「## ${t}」`);
  const { count, rows, errors } = safetyErrors(md);
  assert.equal(count, 7, '安全底線剛好 7 條');
  assert.deepEqual(errors, []);
  const want = [
    [/token/, ['v2/test/api.test.js']],
    [/CSP/, ['v2/test/api.test.js', 'v2/test/viewer.test.js']],
    [/遠端閘門/, ['v2/test/remote.test.js']],
    [/憑證/, ['v2/test/quota-core.test.js', 'v2/test/keystore.test.js', 'v2/test/agent-auth.test.js']],
    [/回收區/, ['v2/test/core.test.js']],
    [/假的外部世界/, ['v2/test/fake-world.test.js']],
    [/公開閘門/, ['v2/test/public-gate.test.js']],
  ];
  for (const [re, files] of want) {
    const row = rows.find((l) => re.test(l.replace(/（守門：.+）$/, '')));
    assert.ok(row, `安全底線有一條講 ${re}`);
    for (const f of files) assert.ok(row.includes('`' + f + '`'), `${re} 那條的守門含 ${f}`);
  }
});

test('AC10.2 新 CLAUDE.md 的路徑存在且與程式一致', () => {
  const md = read('CLAUDE.md');
  const paths = [...new Set([...md.matchAll(/`([^`\n]+)`/g)].map((m) => m[1].replace(/[:：].*$/, '').replace(/\/$/, '')).filter((s) => REPO_PATH.test(s)))];
  assert.ok(paths.length >= 20, `抓到 ${paths.length} 個路徑`);
  for (const p of paths) assert.ok(fs.existsSync(path.join(REPO, p)), `${p} 存在`);
  const inv = section(md, '架構不變量');
  assert.match(inv, /1500ms/, '信任時間：沒有監看 1500ms');
  assert.match(inv, /10000ms/, '信任時間：有監看 10000ms');
  assert.doesNotMatch(md, /超過 10 秒才重掃/, '不再只寫「10 秒」');
});

test('AC10.3 安全底線缺守門測試時報紅', () => {
  const fake = [
    '## 安全底線', '',
    '1. token 一律要帶（守門：`v2/test/nope.test.js`）',
    '2. CSP 不放寬',
    '3. 遠端閘門在最前面（守門：`v2/test/core.test.js`）',
    '', '## 架構不變量', '',
  ].join('\n');
  const { errors } = safetyErrors(fake, { tests: allTests(REPO).filter((f) => f !== 'v2/test/core.test.js') });
  assert.equal(errors.length, 3, errors.join('\n'));
  assert.ok(errors.some((e) => e.startsWith('第 1 條') && e.includes('nope.test.js') && e.includes('不存在')));
  assert.ok(errors.some((e) => e.startsWith('第 2 條') && e.includes('沒有「（守門：')));
  assert.ok(errors.some((e) => e.startsWith('第 3 條') && e.includes('npm test 不會跑')));
});

test('AC10.4 舊必讀不變量全數移入模組宣告', () => {
  const md = read('CLAUDE.md');
  const sec = section(md, '模組宣告');
  assert.ok(sec && sec.includes('docs/AI/features.md') && sec.includes('v2/modules/') && sec.includes('module.json'), '說明宣告的位置與格式並指向 features.md');
  const decls = loadDecls(), ids = new Set(decls.map((d) => d.id));
  for (const id of ['windows', 'terminal', 'agents', 'bgjobs', 'termshare', 'remote', 'quota', 'viewer', 'mobile', 'motion', 'brief', 'plugins', 'sidebar', 'ctxwin', 'packaging']) assert.ok(ids.has(id), `舊必讀主題 ${id} 有宣告`);
  const inv = decls.filter((d) => d.id !== 'brief').map((d) => [].concat(d.invariants).join('\n')).join('\n');
  const KEYS = ['detach', 'killAllAndWait', 'isShell', 'LEGACY_AGENT', 'agents.get', 'runBackground', 'bg-runner.snap.json', 'size', 'listener', 'allow-same-origin', 'MOBILE_MQ', 'motion-map.js', 'motion-ok', 'ISSUE_RE', 'ASK_HEAD_RE', 'local:false', 'launch()', 'asar: false', 'npmRebuild: false', 'productName'];
  for (const k of KEYS) assert.ok(inv.includes(k), `關鍵字「${k}」在某份宣告的 invariants`);
  assert.equal(decls.find((d) => d.id === 'brief').invariants, '無（舊 CLAUDE.md 未列）');
});

test('AC10.5 舊鐵律 1、2、4 移進架構不變量與模組宣告', () => {
  const md = read('CLAUDE.md');
  const inv = section(md, '架構不變量');
  assert.match(inv, /cc-client/); assert.match(inv, /cache/); assert.match(inv, /可再生/);
  assert.match(inv, /jsonl/); assert.match(inv, /cwd/);
  assert.match(inv, /拋棄式對話|CC_HOME/);
  const decls = loadDecls(), get = (id) => [].concat(decls.find((d) => d.id === id).invariants).join('\n');
  assert.match(get('conversations'), /cwd/); assert.match(get('conversations'), /jsonl/); assert.match(get('conversations'), /cc-client/);
  assert.match(get('pty'), /注入/); assert.match(get('pty'), /拋棄式對話/);
  const safety = items(section(md, '安全底線')).join('\n');
  assert.equal(items(section(md, '安全底線')).length, 7, '安全底線仍是 7 條');
  assert.doesNotMatch(safety, /cc-client|jsonl|拋棄式對話/, '這三條不在安全底線裡');
});
