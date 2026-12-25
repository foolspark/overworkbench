// node --test v2/test/spec-ask.test.js — T-029 S5：ask-cli（加題與改狀態；只碰拋棄式資料夾，不寫真的 ISSUES.md）。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'spec', 'ask-cli.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ask-'));
let seq = 0;
const mk = (files) => { const d = path.join(TMP, `p${++seq}`); fs.mkdirSync(d); for (const [k, v] of Object.entries(files)) fs.writeFileSync(path.join(d, k), v); return d; };
const run = (cwd, ...args) => { const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: { ...process.env, CC_HOME: TMP } }); return { code: r.status, out: r.stdout, err: r.stderr }; };
const rd = (d, n = 'ISSUES.md') => { try { return fs.readFileSync(path.join(d, n), 'utf8'); } catch { return null; } };
const BASE = '- [ ] T-9 〔Claude〕〔執行〕標題\n  - 待確認：\n    1. AC1.1 一（是／否）\n    2. AC1.2 二（是／否）\n- [ ] T-10 〔我〕〔執行〕別張\n';

test('AC6.1 ask-cli add 只印題號且 - 開頭的值照收', () => {
  const d = mk({ 'ISSUES.md': BASE });
  const r = run(d, 'T-9', 'add', '--text', 'GAP-1 缺口說明', '--sub', '- 前置：…');
  assert.deepEqual([r.code, r.out], [0, '3\n']);
  assert.equal(rd(d), '- [ ] T-9 〔Claude〕〔執行〕標題\n  - 待確認：\n    1. AC1.1 一（是／否）\n    2. AC1.2 二（是／否）\n    3. GAP-1 缺口說明\n      - 前置：…\n- [ ] T-10 〔我〕〔執行〕別張\n');
  const r2 = run(d, 'T-9', 'add', '--text', 'GAP-1 缺口說明', '--sub', '- 前置：…');
  assert.deepEqual([r2.code, r2.out], [0, '3\n'], '冪等也印既有題號');
});

test('AC6.2 ask-cli status 包 setStatus', () => {
  const d = mk({ 'ISSUES.md': BASE });
  const r = run(d, 'T-9', 'status', '?');
  assert.deepEqual([r.code, r.out], [0, '']);
  assert.equal(rd(d), BASE.replace('- [ ] T-9', '- [?] T-9'));
});

test('AC6.3 ask-cli 拒絕格式不符、含換行、錯誤符號與歸檔票', () => {
  const d = mk({ 'ISSUES.md': BASE });
  const d2 = mk({ 'ISSUES.md': '- [ ] T-1 〔我〕〔執行〕a\n', 'ISSUES-archive.md': '- [x] T-9 〔我〕〔執行〕舊\n' });
  const s = [rd(d), rd(d2), rd(d2, 'ISSUES-archive.md')];
  const a = run(d, 'T-9', 'add', '--text', '畫面怪怪的');
  const b = run(d, 'T-9', 'add', '--text', 'AC1.1 第一行\n第二行');
  const c = run(d, 'T-9', 'status', 'z');
  const e = run(d2, 'T-9', 'add', '--text', 'AC1.1 x');
  for (const r of [a, b, c, e]) { assert.equal(r.code, 1); assert.equal(r.out, ''); assert.ok(r.err.trim()); }
  assert.match(e.err, /先把該票改回未完成/);
  assert.deepEqual([rd(d), rd(d2), rd(d2, 'ISSUES-archive.md')], s);
  assert.equal(run(d, 'T-9', 'add').code, 1, '缺 --text');
  assert.equal(run(d, 'T-9').code, 1, '缺子指令');
});

test('CC-132 ask-cli 題文收「｜」、子行沒列點自動補「- 」', () => {
  const d = mk({ 'ISSUES.md': BASE });
  const r = run(d, 'T-9', 'add', '--text', 'GAP-1 缺口（A 甲／B 乙）預設：A｜理由：一句話｜已自動套用', '--sub', '前置：開著', '--sub', '- 步驟 1：按下');
  assert.deepEqual([r.code, r.out, r.err], [0, '3\n', '']);
  assert.ok(rd(d).includes('    3. GAP-1 缺口（A 甲／B 乙）預設：A｜理由：一句話｜已自動套用\n      - 前置：開著\n      - 步驟 1：按下\n'), rd(d));
});

test('CC-132 ask-cli GAP 題號格式不對或重號時報下一個可用編號、不寫檔', () => {
  const d = mk({ 'ISSUES.md': BASE.replace('    2. AC1.2 二（是／否）\n', '    2. AC1.2 二（是／否）\n    3. GAP-1 已有（A 甲／B 乙）\n    4. 〔GAP-4／S5 AC1.2〕舊格式\n') });
  const s = rd(d);
  for (const [text, re] of [['GAP-S5-1 新缺口', /GAP-<數字>.*GAP-5/], ['GAP3 新缺口', /GAP-5/], ['GAP-1 另一題', /GAP-1 在 T-9 已經用過，下一個可用的是 GAP-5/], ['AC1.2|GAP-5 混寫', /一題只寫一個/]]) {
    const r = run(d, 'T-9', 'add', '--text', text);
    assert.equal(r.code, 1, text); assert.equal(r.out, ''); assert.match(r.err, re, text);
  }
  assert.equal(rd(d), s);
  assert.deepEqual([run(d, 'T-9', 'add', '--text', 'GAP-1 已有（A 甲／B 乙）').out, run(d, 'T-9', 'add', '--text', 'GAP-5 新缺口').out], ['3\n', '5\n'], '同題重送冪等、正確題號照寫');
});
