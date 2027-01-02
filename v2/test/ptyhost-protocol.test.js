// T-035 S1：PTY 主機協定（純邏輯）。凍結格式的樣本寫死在這裡，改編碼就會紅。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../ptyhost/protocol.js';

test('AC4.1 角色與版本相容性的允許表，且凍結格式不變', () => {
  assert.equal(P.PROTOCOL_VERSION, 1);
  // (a) server＋不相容：只有 shutdown
  const bad = { role: 'server', compatible: false };
  const a = ['spawn', 'attach', 'list', 'kill-all-and-exit', 'shutdown'].filter((t) => P.canSend(t, bad));
  assert.deepEqual(a, ['shutdown']);
  // (b) control＋相容：只有 release-request
  const ctl = { role: 'control', compatible: true };
  const b = ['spawn', 'attach', 'subscribe', 'release-request'].filter((t) => P.canSend(t, ctl));
  assert.deepEqual(b, ['release-request']);
  // attach 不帶 bin／args／env
  const att = JSON.parse(P.encode(P.attach('t1')));
  assert.equal(att.t, 'attach');
  for (const k of ['bin', 'args', 'env']) assert.ok(!(k in att), k);
  // 凍結訊息逐字
  assert.equal(P.encode(P.handshake({ secret: 'ab', role: 'server', kind: 'cc-web', pid: 123 })),
    '{"t":"handshake","protocol":1,"secret":"ab","role":"server","kind":"cc-web","pid":123}');
  assert.equal(P.encode(P.handshakeReply({ ok: true })), '{"t":"handshake-reply","ok":true,"protocol":1}');
  assert.equal(P.encode(P.handshakeReply({ ok: false, reason: 'protocol-mismatch' })),
    '{"t":"handshake-reply","ok":false,"reason":"protocol-mismatch","protocol":1}');
  assert.equal(P.encode(P.shutdown()), '{"t":"shutdown"}');
});

test('編解碼來回、壞輸入回 null；其餘訊息帶需要的欄位', () => {
  assert.deepEqual(P.decode(P.encode(P.out('t1', 5, 'hi'))), { t: 'out', id: 't1', seq: 5, data: 'hi' });
  assert.equal(P.decode('not json'), null);
  assert.equal(P.decode('{"x":1}'), null);
  assert.deepEqual(P.spawn('t1', { bin: 'sh', args: ['-c'], env: { A: '1' }, cwd: '/', cols: 80, rows: 24 }).bin, 'sh');
  assert.equal(P.snapshot('t1', 7, 'S').seq, 7);
  assert.deepEqual(P.exit('t1', { exitCode: 2 }), { t: 'exit', id: 't1', exitCode: 2, error: null });
  assert.equal(P.exit('t1', { error: 'boom' }).error, 'boom');
  assert.equal(P.meta('t1', { title: 'x' }).t, 'meta');
  assert.equal(P.metaUpdate('t1', { title: 'y' }).t, 'meta-update');
  assert.equal(P.canSend('spawn', { role: 'server', compatible: true }), true);
  assert.equal(P.canSend('attach', { role: 'server', compatible: true }), true);
  assert.equal(P.canSend('unknown', { role: 'server', compatible: true }), false);
  assert.equal(P.isCompatible(1), true);
  assert.equal(P.isCompatible(2), false);
});
