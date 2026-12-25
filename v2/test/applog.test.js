// node --test v2/test/applog.test.js — CC-65 改良 3：錯誤寫進日誌檔（輪替、遮罩、非同步），意見回報可附上
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppLog } from '../core/applog.js';
import { composeIssue } from '../core/feedback.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-applog-'));
const read = (dir, f = 'app.log') => fs.readFileSync(path.join(dir, f), 'utf8');

test('AC1.1 console 警告同時寫進日誌檔', async () => {
  const dir = tmp(), printed = [];
  const con = { warn: (...a) => printed.push(['warn', a.join(' ')]), error: (...a) => printed.push(['error', a.join(' ')]) };
  const log = createAppLog({ dir });
  log.install(con);
  log.install(con); // 重複安裝不重複寫
  con.warn('[cc] 測試警告', 42);
  con.error('[cc] 測試錯誤', new Error('壞了'));
  await log.flush();
  assert.deepEqual(printed.map((p) => p[0]), ['warn', 'error'], '照樣印出');
  const t = read(dir);
  assert.match(t, /^\d{4}-\d\d-\d\dT[\d:.]+Z WARN \[cc\] 測試警告 42$/m);
  assert.match(t, /ERROR \[cc\] 測試錯誤 Error: 壞了/);
  assert.equal(t.trim().split('\n').length, 2);
});

test('AC2.1 寫檔失敗不影響呼叫端', async () => {
  const dir = tmp(), file = path.join(dir, 'blocked');
  fs.writeFileSync(file, 'x'); // 拿檔案當資料夾：mkdir／append 一定失敗
  const log = createAppLog({ dir: file });
  log.write('WARN', 'x');
  await log.flush();
  assert.deepEqual(await log.tail(), []);
});

test('AC3.1 超過上限就輪替、最多 3 份', async () => {
  const dir = tmp();
  const log = createAppLog({ dir, maxBytes: 200 });
  for (let i = 0; i < 40; i++) log.write('WARN', `第 ${i} 行 ${'x'.repeat(30)}`);
  await log.flush();
  const files = fs.readdirSync(dir).sort();
  assert.deepEqual(files, ['app.1.log', 'app.2.log', 'app.log']);
  assert.ok(fs.statSync(path.join(dir, 'app.log')).size <= 200);
  assert.match(read(dir), /第 39 行/);
  const t = await log.tail({ lines: 3 });
  assert.equal(t.length, 3);
  assert.match(t.at(-1), /第 39 行/);
});

test('AC4.1 寫入前遮掉家目錄、使用者名稱、token 與金鑰', async () => {
  const dir = tmp();
  const log = createAppLog({ dir, home: 'C:\\Users\\alice', user: 'alice' });
  log.addSecret('f00dbabe'.repeat(6));
  log.write('ERROR', [
    '讀不到 C:\\Users\\alice\\.claude\\x.json 與 C:/Users/alice/y',
    '使用者 alice 的 token f00dbabe'.repeat(1) + 'f00dbabe'.repeat(5),
    'ws://127.0.0.1:4848/ws?token=abc123&x=1 header x-cc-token: zzz999',
    'Authorization: Bearer eyJhbGciOi.xyz',
    'key sk-ant-api03-AbCdEf_123456789012345 ghp_abcdefghijklmnopqrstuvwxyz0123 AIzaSyA1234567890abcdefghijklmnopqrstu',
  ].join(' | '));
  await log.flush();
  const t = read(dir);
  for (const bad of ['alice', 'f00dbabe'.repeat(6), 'abc123', 'zzz999', 'eyJhbGciOi', 'sk-ant-api03', 'ghp_abcdef', 'AIzaSyA123']) assert.ok(!t.includes(bad), `不該出現 ${bad}：${t}`);
  assert.match(t, /~[\\/]\.claude/);
  assert.match(t, /\[已遮蔽\]/);
});

test('AC5.1 回報勾選才附上日誌', async () => {
  const base = { type: 'bug', title: 't', body: 'b', original: '' };
  assert.ok(!composeIssue(base).body.includes('最近的日誌'));
  const long = Array.from({ length: 500 }, (_, i) => `2026-12-09T00:00:00.000Z WARN 第 ${i} 行 C:\\Users\\alice\\p`);
  const body = composeIssue({ ...base, logs: long }).body;
  assert.match(body, /<details><summary>最近的日誌<\/summary>/);
  assert.match(body, /第 499 行/);
  assert.ok(!body.includes('第 0 行'), '只附最後幾行');
  const block = body.slice(body.indexOf('最近的日誌'));
  assert.ok(block.length < 4600, '有字數上限');
});
