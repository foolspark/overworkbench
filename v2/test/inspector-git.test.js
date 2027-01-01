// T-036 S6：資訊欄「抓 git 狀態」與「畫整理按鈕」是兩個判斷，抓取仍只在 devflow.git-buttons 開啟時發生（B13）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FILE = path.join(__dirname, '..', 'web', 'js', 'ui', 'inspector.js');
const GATE = "plug.on('devflow.git-buttons')";

// 回傳 { fetchLine, drawLine }；斷言失敗就丟錯
function checkGitBlock(src) {
  const lines = src.split(/\r?\n/);
  const count = src.split('/api/git/status').length - 1;
  assert.equal(count, 1, `/api/git/status 應恰好出現 1 次，實得 ${count}`);
  const fetchIdx = lines.findIndex((l) => l.includes("api.get('/api/git/status"));
  assert.ok(fetchIdx >= 0, '找不到抓狀態的呼叫');
  // 抓取所在的 if / else if 判斷：往上最多 1 行（else if 的前一行是 if 條件）
  const cond = lines.slice(Math.max(0, fetchIdx - 1), fetchIdx + 1).join('\n');
  assert.ok(cond.includes(GATE), '抓狀態的呼叫不在 git-buttons 判斷內');
  // 條件方向：清除狀態的分支用否定條件，抓取在它的 else 分支
  const prev = lines[fetchIdx - 1] || '';
  assert.ok(prev.includes('!' + GATE) && /git\s*=\s*null/.test(prev), '清除 git 狀態的分支不是 !git-buttons 否定條件');
  assert.ok(/^\s*else\b/.test(lines[fetchIdx]), '抓狀態的呼叫不在否定條件的 else 分支');
  const drawIdx = lines.findIndex((l, i) => i !== fetchIdx && l.includes(GATE) && l.includes("bgOk('reorganize')") && l.includes('gitButtons('));
  assert.ok(drawIdx >= 0, '畫整理按鈕沒有獨立的 git-buttons + bgOk(reorganize) 判斷');
  const branchLines = lines.filter((l) => l.includes("api.get('/api/branch"));
  assert.ok(branchLines.length >= 1, '找不到 /api/branch 抓取');
  for (const l of branchLines) assert.ok(!l.includes('plug.on('), '/api/branch 的抓取不該在 plug.on 判斷內');
  const bi = lines.findIndex((l) => l.includes("api.get('/api/branch"));
  assert.ok(!lines[bi].includes('plug.on(') && !(lines[bi - 1] || '').includes('plug.on('), '/api/branch 的抓取不該在 plug.on 判斷內');
}

test('AC5.1 資訊欄只在 git-buttons 開啟時抓狀態，抓取與畫按鈕分開判斷', () => {
  checkGitBlock(fs.readFileSync(FILE, 'utf8'));
});

test('AC5.2 抓狀態被移出 git-buttons 判斷時斷言轉紅', () => {
  const src = fs.readFileSync(FILE, 'utf8');
  checkGitBlock(src); // 真檔通過
  const lines = src.split(/\r?\n/);
  const fi = lines.findIndex((l) => l.includes("api.get('/api/git/status"));
  // 移出判斷：把抓取改成無條件
  lines[fi - 1] = lines[fi - 1].replace(GATE, 'true');
  lines[fi] = lines[fi].replace(GATE, 'true');
  assert.throws(() => checkGitBlock(lines.join('\n')), /抓狀態的呼叫不在 git-buttons 判斷內/);
});

test('AC5.2 git-buttons 判斷方向反過來時斷言轉紅', () => {
  const src = fs.readFileSync(FILE, 'utf8');
  const lines = src.split(/\r?\n/);
  const fi = lines.findIndex((l) => l.includes("api.get('/api/git/status"));
  assert.ok(lines[fi - 1].includes('!' + GATE));
  lines[fi - 1] = lines[fi - 1].replace('!' + GATE, GATE);
  assert.throws(() => checkGitBlock(lines.join('\n')), /否定條件/);
});
