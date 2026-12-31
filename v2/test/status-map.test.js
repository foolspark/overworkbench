// T-041 AC6.1：狀態元件純邏輯 status-map.js（合成摘要、晶片文字與 b813bea 一致、降級）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcFile = path.join(here, '..', 'web', 'js', 'status-map.js');
const fx = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 't041', 'usage-chip.json'), 'utf8'));
const { statusSummary } = await import(pathToFileURL(srcFile).href);
const { cacheState, cacheLabel } = await import(pathToFileURL(path.join(here, '..', 'web', 'js', 'cachettl-map.js')).href);

const NOW = Date.parse('2026-12-31T10:00:00Z');
const liveConv = (agoMs) => ({ agent: 'claude', apiTs: new Date(NOW - agoMs).toISOString(), compact: null });
const live = cacheState(liveConv(10 * 60000 + 30000), NOW); // 剩 49.5 分 → 50
const keys = (r) => r.rows.map((x) => x.key);

test('AC6.1 status-map 原始碼只 import cachettl-map.js', () => {
  const src = fs.readFileSync(srcFile, 'utf8');
  const imps = [...src.matchAll(/^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  const dyn = [...src.matchAll(/import\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.deepEqual([...imps, ...dyn], ['./cachettl-map.js']);
});

test('AC6.1 status-map 每筆 fixture 的 chip 與 b813bea 的 textContent 逐字相同', () => {
  assert.ok(fx.cases.length >= 6);
  for (const c of fx.cases) {
    const r = statusSummary({ agent: 'claude', usage: c.usage, cache: cacheState(null, NOW), quota: null });
    assert.equal(r.chip, c.chip, c.name);
    assert.equal(keys(r).includes('ctx'), c.ctx != null, c.name);
    if (c.ctx != null) {
      const row = r.rows.find((x) => x.key === 'ctx');
      assert.equal(row.icon, '🧠');
      assert.equal(row.text, `上下文 ${c.ctx}%`);
      assert.equal(r.title, `上下文 ${c.ctx}%`);
    } else assert.equal(r.title, '');
  }
});

test('AC6.1 status-map claude 快取有效且額度同 agent：三列依序、title 以換行串接', () => {
  const r = statusSummary({ agent: 'claude', usage: fx.cases[0].usage, cache: live, quota: { agent: 'claude', pct: 33, at: '2026-12-31T09:59:00Z' } });
  assert.deepEqual(keys(r), ['ctx', 'cache', 'quota']);
  assert.equal(live.remainMs, 49.5 * 60000);
  assert.equal(r.title, '上下文 40%\n快取剩 50 分（推估）\n額度 33%');
  assert.equal(r.rows[2].text, '額度 33%');
  assert.equal(r.chip, '40%');
});

test('AC6.1 status-map 檢查點：agent 為 codex → 沒有 cache 列、title 不含快取', () => {
  const r = statusSummary({ agent: 'codex', usage: fx.cases[0].usage, cache: live, quota: null });
  assert.equal(keys(r).includes('cache'), false);
  assert.equal(r.title.includes('快取'), false);
});

test('AC6.1 status-map 檢查點：已壓縮或已過期 → cache 列為 cacheLabel 文字、title 不含快取剩', () => {
  const compacted = cacheState({ agent: 'claude', apiTs: new Date(NOW - 60000).toISOString(), compact: { postTokens: 12300 } }, NOW);
  const expired = cacheState(liveConv(2 * 3600000), NOW);
  for (const st of [compacted, expired]) {
    const r = statusSummary({ agent: 'claude', usage: fx.cases[0].usage, cache: st, quota: null });
    const row = r.rows.find((x) => x.key === 'cache');
    assert.equal(row.text, cacheLabel(st).text);
    assert.equal(r.title.includes('快取剩'), false);
  }
  const none = statusSummary({ agent: 'claude', usage: fx.cases[0].usage, cache: cacheState(null, NOW), quota: null });
  assert.equal(keys(none).includes('cache'), false);
});

test('AC6.1 status-map 檢查點：quota 為 null 或 agent 不同 → 沒有 quota 列、title 不含額度', () => {
  for (const q of [null, undefined, { agent: 'codex', pct: 50, at: '2026-12-31T09:59:00Z' }]) {
    const r = statusSummary({ agent: 'claude', usage: fx.cases[0].usage, cache: live, quota: q });
    assert.equal(keys(r).includes('quota'), false);
    assert.equal(r.title.includes('額度'), false);
  }
});

test('AC6.1 status-map 檢查點：usage 缺 ctx → chip 照 b813bea、沒有 ctx 列、不拋例外', () => {
  for (const c of fx.cases.filter((x) => x.ctx == null)) {
    let r;
    assert.doesNotThrow(() => { r = statusSummary({ agent: 'claude', usage: c.usage, cache: live, quota: { agent: 'claude', pct: 5, at: '2026-12-31T09:59:00Z' } }); });
    assert.equal(r.chip, c.chip);
    assert.equal(keys(r).includes('ctx'), false);
    assert.equal(r.title, '快取剩 50 分（推估）\n額度 5%');
  }
  assert.doesNotThrow(() => statusSummary({}));
  assert.doesNotThrow(() => statusSummary());
});
