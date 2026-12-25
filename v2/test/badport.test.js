// CC-48：port:0 讓系統挑的 port 偶爾落在 fetch／Chromium 拒連的清單上（bad port），要重挑
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { isBadPort, listenLocal } from '../server/badport.js';

test('isBadPort：WHATWG fetch 的 bad port 清單', () => {
  for (const p of [6000, 6665, 6669, 5060, 10080, 2049, 22]) assert.equal(isBadPort(p), true, String(p));
  for (const p of [4848, 5671, 6001, 6670, 8443, 50000]) assert.equal(isBadPort(p), false, String(p));
});

test('isBadPort：Node 的 fetch 真的擋清單上的 port', async () => {
  const err = await fetch('http://127.0.0.1:6000/').then(() => null, (e) => e);
  assert.match(String(err?.cause?.message), /bad port/);
});

test('listenLocal：port 0 拿到 bad port 就關掉重挑', async () => {
  const got = [6000, 6666, 51234];
  const log = [];
  const s = { listen(port, host, cb) { s._p = port === 0 ? got.shift() : port; log.push('listen:' + s._p); setImmediate(cb); }, address: () => ({ port: s._p }), close(cb) { log.push('close'); setImmediate(cb); } };
  await listenLocal(s, 0);
  assert.equal(s.address().port, 51234);
  assert.deepEqual(log, ['listen:6000', 'close', 'listen:6666', 'close', 'listen:51234'], '同一個 server 關掉再挑');
});

test('listenLocal：指定的 port 照用，不重挑', async () => {
  const log = [];
  const s = { listen(port, host, cb) { s._p = port; log.push('listen:' + port); setImmediate(cb); }, address: () => ({ port: s._p }), close(cb) { log.push('close'); cb(); } };
  await listenLocal(s, 6000);
  assert.deepEqual(log, ['listen:6000']);
});

test('listenLocal：真的 listen，拿到的不是 bad port', async () => {
  const s = net.createServer();
  await listenLocal(s, 0);
  assert.equal(isBadPort(s.address().port), false);
  await new Promise((r) => s.close(r));
});
