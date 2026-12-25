// 伺服器端終端鏡像（#152）：接上／重連時的重播內容要等同一直接著的前端看到的畫面
import { test } from 'node:test';
import assert from 'node:assert/strict';
import headless from '@xterm/headless';
import { createMirror } from '../core/termmirror.js';

const { Terminal } = headless;
const flush = (term) => new Promise((r) => term.write('', r));
async function replayInto(snapshot, cols, rows) {
  const term = new Terminal({ cols, rows, scrollback: 10000, allowProposedApi: true });
  term.write(snapshot); await flush(term);
  return term;
}
const lines = (term) => {
  const b = term.buffer.active; const out = [];
  for (let i = 0; i < b.length; i++) out.push(b.getLine(i).translateToString(true));
  return out;
};
const settle = () => new Promise((r) => setTimeout(r, 50));

test('createMirror_OutputBeyondOldRawLimit_ReplayKeepsEarliestLines', async () => {
  const m = createMirror({ cols: 120, rows: 30 });
  const pad = 'x'.repeat(100);
  for (let i = 0; i < 4000; i++) m.write(`\x1b[32mline ${i}\x1b[0m ${pad}\r\n`); // 約 450K 字元，超過舊的 400K 原始尾段
  for (let i = 0; i < 200; i++) m.write(`\x1b7\x1b[30;1Hspinner ${i}\x1b8`); // 原地重畫
  await settle();
  const got = lines(await replayInto(m.snapshot(), 120, 30));
  assert.equal(got[0].startsWith('line 0 '), true, '最早的一行還在');
  assert.ok(got.some((l) => l.startsWith('line 3999 ')));
  m.dispose();
});

test('createMirror_SnapshotBeforeParsed_IncludesPendingOutput', async () => {
  const m = createMirror({ cols: 40, rows: 5 });
  m.write('first\r\n');
  await settle();
  m.write('second\r\n'); // 還沒解析就接上：原樣接在已解析的狀態後面，不漏
  const got = lines(await replayInto(m.snapshot(), 40, 5));
  assert.deepEqual(got.slice(0, 2), ['first', 'second']);
  m.dispose();
});

test('createMirror_FullscreenMouseMode_ReplayRestoresModesAndAltScreen', async () => {
  const m = createMirror({ cols: 40, rows: 5 });
  m.write('history\r\n\x1b[?1049h\x1b[?1002h\x1b[?1006h\x1b[?25l\x1b[Hfull screen');
  await settle();
  const snap = m.snapshot();
  const t = await replayInto(snap, 40, 5);
  assert.equal(t.buffer.active.type, 'alternate');
  assert.equal(t.modes.mouseTrackingMode, 'drag');
  assert.match(snap, /\x1b\[\?1006h/, 'SGR 滑鼠編碼（serialize 外掛不還原）');
  assert.match(snap, /\x1b\[\?25l/);
  assert.equal(t.buffer.alternate.getLine(0).translateToString(true), 'full screen');
  assert.equal(t.buffer.normal.getLine(0).translateToString(true), 'history');
  m.write('\x1b[?1006l\x1b[?25h'); await settle();
  assert.doesNotMatch(m.snapshot(), /\x1b\[\?1006h|\x1b\[\?25l/);
  m.dispose();
});

test('createMirror_Resize_AppliesAfterEarlierOutputAndReplaysAtNewWidth', async () => {
  const m = createMirror({ cols: 20, rows: 5 });
  m.write('a'.repeat(15) + '\r\n');
  m.resize(10, 5); // 在 15 個 a 之後才生效
  m.write('b'.repeat(8));
  await settle();
  const got = lines(await replayInto(m.snapshot(), 10, 5)).filter(Boolean);
  assert.deepEqual(got, ['a'.repeat(10), 'a'.repeat(5), 'b'.repeat(8)]);
  m.dispose();
});

test('createMirror_Disposed_IgnoresWrites', async () => {
  const m = createMirror({ cols: 20, rows: 5 });
  m.dispose();
  m.write('x'); m.resize(10, 5);
  assert.equal(m.snapshot(), '');
});
