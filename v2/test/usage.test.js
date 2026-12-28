// 使用計數核心 usage.js（T-034 R6）：只記功能入口 id 的次數與最後使用日
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

delete process.env.CC_BOOT_TEST;
const P = await import('../core/paths.js');
const { createUsage, USAGE_IDS, flushWithTimeout } = await import('../core/usage.js');

const ID_RE = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$/;
const fileOf = (dir) => path.join(dir, 'usage.json');
const readFile = (dir) => JSON.parse(fs.readFileSync(fileOf(dir), 'utf8'));
const fresh = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-usage-'));
const at = (y, m, d, h = 10) => () => new Date(y, m - 1, d, h, 0, 0);

test('AC6.1 usage 只累加白名單 id 並寫出 count 與 last', async () => {
  assert.ok(USAGE_IDS.length >= 20 && USAGE_IDS.length <= 30, `id 數 ${USAGE_IDS.length}`);
  assert.ok(Object.isFrozen(USAGE_IDS));
  assert.equal(new Set(USAGE_IDS).size, USAGE_IDS.length);
  for (const id of USAGE_IDS) assert.match(id, ID_RE);
  assert.ok(USAGE_IDS.includes('spec.open') && USAGE_IDS.includes('kb.open'));

  fs.rmSync(fileOf(P.DATA_DIR), { force: true });
  const u = createUsage({ now: at(2026, 12, 25) });
  try {
    assert.equal(u.add(['spec.open', 'spec.open', 'kb.open', 'not.a.real.id']), 3);
    await u.flush();
    const got = JSON.parse(fs.readFileSync(path.join(P.DATA_DIR, 'usage.json'), 'utf8'));
    assert.deepEqual(got, { v: 1, counts: { 'spec.open': { count: 2, last: '2026-12-25' }, 'kb.open': { count: 1, last: '2026-12-25' } } });
    assert.ok(!JSON.stringify(got).includes('not.a.real.id'));
    for (const v of Object.values(got.counts)) assert.deepEqual(Object.keys(v).sort(), ['count', 'last']);
  } finally { u.stop(); }
});

test('AC6.2 flush 重讀合併不蓋掉其他行程或清除後的檔案，壞檔當空表、寫入失敗被吞掉且 CC_BOOT_TEST 時是 no-op', async () => {
  // 案例一：兩個實例各自累加，後 flush 的重讀合併
  {
    const dir = fresh();
    fs.writeFileSync(fileOf(dir), JSON.stringify({ v: 1, counts: { 'spec.open': { count: 5, last: '2026-12-20' } } }));
    const A = createUsage({ dataDir: dir, now: at(2026, 12, 24) });
    const B = createUsage({ dataDir: dir, now: at(2026, 12, 25) });
    try {
      A.add(['spec.open', 'spec.open']); B.add(['spec.open', 'spec.open', 'spec.open']);
      await A.flush(); await B.flush();
      assert.deepEqual(readFile(dir).counts['spec.open'], { count: 10, last: '2026-12-25' });
      await A.flush(); await B.flush();
      assert.deepEqual(readFile(dir).counts['spec.open'], { count: 10, last: '2026-12-25' });
    } finally { A.stop(); B.stop(); }
  }
  // 案例二：flush 前外部把檔案清空，舊的 5 不被寫回
  {
    const dir = fresh();
    fs.writeFileSync(fileOf(dir), JSON.stringify({ v: 1, counts: { 'spec.open': { count: 5, last: '2026-12-20' } } }));
    const u = createUsage({ dataDir: dir, now: at(2026, 12, 25) });
    try {
      u.add(['spec.open', 'spec.open']);
      fs.rmSync(fileOf(dir) + '.bak', { force: true });
      fs.writeFileSync(fileOf(dir), JSON.stringify({ v: 1, counts: {} }));
      await u.flush();
      assert.equal(readFile(dir).counts['spec.open'].count, 2);
      await u.flush();
      assert.equal(readFile(dir).counts['spec.open'].count, 2);
    } finally { u.stop(); }
  }
  // 案例三：壞檔當空表
  {
    const dir = fresh();
    fs.writeFileSync(fileOf(dir), '{ not json');
    const u = createUsage({ dataDir: dir });
    try { assert.deepEqual(await u.snapshot(), { v: 1, counts: {} }); } finally { u.stop(); }
    // 格式不符也當空表
    fs.writeFileSync(fileOf(dir), JSON.stringify({ v: 2, counts: [] }));
    const u2 = createUsage({ dataDir: dir });
    try { assert.deepEqual(await u2.snapshot(), { v: 1, counts: {} }); } finally { u2.stop(); }
  }
  // 案例四：寫入失敗吞掉、pending 保留，下次成功
  {
    const dir = fresh();
    const { writeJsonAtomic, readJson } = await import('../core/store.js');
    let fail = true;
    const u = createUsage({ dataDir: dir, now: at(2026, 12, 25), readJson, writeJsonAtomic: async (f, v) => { if (fail) throw new Error('boom'); return writeJsonAtomic(f, v); } });
    try {
      u.add(['kb.open']);
      await u.flush(); // 不 reject
      assert.equal((await u.snapshot()).counts['kb.open'].count, 1);
      assert.ok(!fs.existsSync(fileOf(dir)));
      fail = false;
      await u.flush();
      assert.equal(readFile(dir).counts['kb.open'].count, 1);
    } finally { u.stop(); }
  }
  // 1e9 上限
  {
    const dir = fresh();
    fs.writeFileSync(fileOf(dir), JSON.stringify({ v: 1, counts: { 'kb.open': { count: 999999999, last: '2026-01-01' } } }));
    const u = createUsage({ dataDir: dir, now: at(2026, 12, 25) });
    try {
      u.add(['kb.open', 'kb.open', 'kb.open']);
      assert.equal((await u.snapshot()).counts['kb.open'].count, 1e9);
      await u.flush();
      assert.equal(readFile(dir).counts['kb.open'].count, 1e9);
    } finally { u.stop(); }
  }
  // clear 與 flushWithTimeout
  {
    const dir = fresh();
    const u = createUsage({ dataDir: dir });
    try {
      u.add(['kb.open']); await u.flush();
      u.add(['kb.open']);
      await u.clear();
      assert.deepEqual(readFile(dir), { v: 1, counts: {} });
      assert.deepEqual(await u.snapshot(), { v: 1, counts: {} });
      await flushWithTimeout({ flush: () => Promise.reject(new Error('x')) });
      await flushWithTimeout({ flush: () => new Promise(() => {}) }, 20);
    } finally { u.stop(); }
  }
  // 案例五：CC_BOOT_TEST 時是 no-op
  {
    fs.rmSync(fileOf(P.DATA_DIR), { force: true });
    process.env.CC_BOOT_TEST = '1';
    try {
      const u = createUsage();
      assert.doesNotThrow(() => u.add(['kb.open']));
      await u.flush(); await u.clear();
      assert.deepEqual(await u.snapshot(), { v: 1, counts: {} });
      u.stop();
      assert.ok(!fs.existsSync(fileOf(P.DATA_DIR)));
    } finally { delete process.env.CC_BOOT_TEST; }
  }
});
