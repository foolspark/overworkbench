// T-031 盤點結果存讀（v2/core/triage.js 的 saveResult／readLatest／readPrev／prune）：拋棄式 CC_HOME，不碰真的 ~/.claude
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR, folderOf } from '../core/paths.js';
import { saveResult, readLatest, readPrev, isResultName, prune, triageKey } from '../../features/handoff/lib/triage.js';

const mk = (dir, at, status = 'pending') => ({
  version: 1, dir, key: triageKey(dir), at, snapshot: {}, classified: [], trimmed: false, ai: { status },
});
const nameOf = (at) => at.replace(/[:.]/g, '-') + '.json';
const subdir = (dir) => path.join(DATA_DIR, 'triage', folderOf(triageKey(dir)));

test('AC12.1 結果檔依時間戳命名存在 triage 子目錄、帶 file 時覆寫同一份', async () => {
  const dir = path.resolve(DATA_DIR, '..', 'proj-a');
  const at = '2026-12-18T10:00:00.123Z';
  const file = await saveResult(dir, mk(dir, at, 'pending'));
  assert.equal(file, '2026-12-18T10-00-00-123Z.json');
  assert.equal(file, nameOf(at));
  assert.ok(fs.existsSync(path.join(subdir(dir), file)));
  const f2 = await saveResult(dir, mk(dir, at, 'ok'), file);
  assert.equal(f2, file);
  assert.deepEqual(fs.readdirSync(subdir(dir)), [file]);
  const latest = await readLatest(dir);
  assert.equal(latest.file, file);
  assert.equal(latest.result.ai.status, 'ok');
  const src = fs.readFileSync(fileURLToPath(new URL('../../features/handoff/lib/triage.js', import.meta.url)), 'utf8');
  assert.match(src, /writeTextAtomic\(/);
  // 沒有結果時
  assert.deepEqual(await readLatest(path.join(dir, 'none')), { file: null, result: null });
});

test('AC12.2 每專案保留最近 20 份、不同大小寫讀到同一份最新', async () => {
  const dir = path.resolve(DATA_DIR, '..', 'Proj-B');
  const base = Date.parse('2026-12-01T00:00:00.000Z');
  const files = [];
  for (let i = 0; i < 20; i++) files.push(await saveResult(dir, mk(dir, new Date(base + i * 1000).toISOString())));
  assert.equal(fs.readdirSync(subdir(dir)).length, 20);
  const upper = dir.toUpperCase();
  const newAt = new Date(base + 100_000).toISOString();
  const nf = await saveResult(upper, mk(upper, newAt));
  const left = fs.readdirSync(subdir(dir)).sort();
  assert.equal(left.length, 20);
  assert.ok(!left.includes(files[0]), '最舊的被刪');
  assert.ok(left.includes(files[1]));
  assert.equal((await readLatest(dir)).file, nf);
  assert.equal((await readLatest(dir.toUpperCase())).file, nf);
  // readPrev：比 file 早的，從新到舊
  const prev = await readPrev(dir, nf, 2);
  assert.deepEqual(prev.map((p) => p.file), [files[19], files[18]]);
  // prune 純函式
  assert.deepEqual(prune(['2026-01-03T00-00-00-000Z.json', '2026-01-01T00-00-00-000Z.json', '2026-01-02T00-00-00-000Z.json'], 2), ['2026-01-01T00-00-00-000Z.json']);
});

test('isResultName 與外部檔名驗證：不准跳出 triage 子目錄', async () => {
  assert.ok(isResultName('2026-12-18T10-00-00-123Z.json'));
  for (const bad of ['../x.json', 'a/b.json', '..\\x.json', '2026-12-18T10-00-00-123Z.json/', 'x.json', '']) assert.ok(!isResultName(bad), bad);
  const dir = path.resolve(DATA_DIR, '..', 'proj-c');
  await assert.rejects(() => saveResult(dir, mk(dir, '2026-12-18T10:00:00.000Z'), '../evil.json'));
});
