// T-035 S3：PTY 主機客戶端與 spawnFn 代理（純邏輯，記憶體內假通道；不起真的主機、不碰真的 CC_HOME）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TermManager } from '../core/pty.js';
import * as P from '../ptyhost/protocol.js';
import { EventEmitter } from 'node:events';
import { launchHost, connectHost, createHostClient, waitForConn, startPtyHost } from '../ptyhost/client.js';

// 假通道：client 寫出的行收進 sent；測試用 feed(msg) 當主機回話
function fakeChannel() {
  const sent = []; let onLine = () => {}; let onClose = () => {}; let closed = false;
  return {
    sent,
    write: (line) => { sent.push(JSON.parse(line)); },
    onLine: (cb) => { onLine = cb; }, onClose: (cb) => { onClose = cb; },
    close: () => { closed = true; onClose(); },
    get closed() { return closed; },
    feed: (msg) => onLine(P.encode(msg)),
    drop: () => onClose(),
  };
}

test('AC5.1 主機 spawnFn 代理同步回傳且 pid 晚到', () => {
  const ch = fakeChannel();
  const client = createHostClient({ channel: ch, idGen: () => 'h1' });
  const events = [];
  const tm = new TermManager({ spawnFn: client.spawnFn, onEvent: (t, ev) => events.push(ev.t) });
  const t = tm.start({ cwd: process.cwd(), shell: true, agent: undefined });
  const pty0 = t.pty;
  assert.equal(t.pid, undefined);
  const sp = ch.sent.find((m) => m.t === 'spawn');
  assert.ok(sp && sp.id === t.id, 'spawn 的 id 就是終端 id（GAP-1，領養才對得上）');
  ch.feed({ t: 'pid', id: t.id, pid: 4321 });
  ch.feed({ t: 'out', id: t.id, seq: 1, data: 'a' });
  ch.feed({ t: 'out', id: t.id, seq: 2, data: 'b' });
  assert.equal(t.pty, pty0);
  assert.equal(t.pid, 4321);
  assert.deepEqual(events, ['pid', 'out', 'out']);
});

test('代理：write／resize／kill 走 host 認得的訊息名；alive／lastOutAt 快取；exit 帶 error 觸發 onExit', () => {
  const ch = fakeChannel();
  let n = 0;
  const client = createHostClient({ channel: ch, idGen: () => `i${++n}`, now: () => 777 });
  const p = client.spawnFn('sh', ['-c'], { cols: 90, rows: 20, cwd: '/x', env: { A: '1' } });
  const sp = ch.sent[0];
  assert.deepEqual([sp.t, sp.bin, sp.cols, sp.rows, sp.cwd], ['spawn', 'sh', 90, 20, '/x']);
  p.write('hi'); p.resize(100, 30); p.kill('SIGKILL');
  assert.deepEqual(ch.sent.slice(1), [
    { t: 'write', id: 'i1', data: 'hi' },
    { t: 'resize', id: 'i1', cols: 100, rows: 30 },
    { t: 'kill', id: 'i1', signal: 'SIGKILL' },
  ]);
  assert.equal(p.alive, true);
  assert.equal(p.lastOutAt, 0);
  const got = [];
  p.onData((d) => got.push(d)); const exits = [];
  p.onExit((e) => exits.push(e));
  ch.feed({ t: 'out', id: 'i1', seq: 1, data: 'x' });
  assert.deepEqual(got, ['x']); assert.equal(p.lastOutAt, 777);
  ch.feed({ t: 'snapshot', id: 'i1', seq: 1, text: 'SNAP' });
  assert.equal(p.screen.snapshot(), 'SNAP');
  ch.feed({ t: 'exit', id: 'i1', exitCode: -1, error: 'cwd-missing' });
  assert.equal(p.alive, false);
  assert.deepEqual(exits, [{ exitCode: -1, error: 'cwd-missing' }]);
  ch.feed({ t: 'exit', id: 'i1', exitCode: 0 }); // 重複 exit 不再觸發
  assert.equal(exits.length, 1);
});

test('通道斷線：所有活著的代理收到 exit（host-lost）', () => {
  const ch = fakeChannel();
  const client = createHostClient({ channel: ch });
  const p = client.spawnFn('sh', [], { cwd: '/' }); const exits = [];
  p.onExit((e) => exits.push(e));
  ch.drop();
  assert.equal(exits[0].error, 'host-lost'); assert.equal(p.alive, false);
});

test('launchHost：argv、detached、stdio ignore、windowsHide、unref', () => {
  const calls = []; let unref = 0;
  const fake = (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { unref: () => { unref++; }, on() {}, once() {} }; };
  const h = launchHost({ spawnProc: fake, execPath: 'node-x', hostScript: '/h.js', idGen: () => 'abcdef012345', env: {} }); // env 給空的：不吃 npm test 設的 CC_PTYHOST_TAG
  assert.equal(h.hostId, 'abcdef012345');
  const c = calls[0];
  assert.equal(c.cmd, 'node-x');
  assert.deepEqual(c.args, ['/h.js', '--cc-ptyhost', '--cc-ptyhost-id=abcdef012345']);
  assert.equal(c.opts.detached, true); assert.equal(c.opts.stdio, 'ignore'); assert.equal(c.opts.windowsHide, true);
  assert.equal(unref, 1);
});

test('waitForConn：每 50ms 輪詢、上限 5000ms；逾時回 null', async () => {
  let t = 0; let reads = 0; const sleeps = [];
  const r = await waitForConn({ read: async () => { reads++; return reads === 3 ? { pipe: 'p' } : null; }, sleep: async (ms) => { sleeps.push(ms); t += ms; }, now: () => t });
  assert.deepEqual(r, { pipe: 'p' }); assert.deepEqual(sleeps, [50, 50]);
  t = 0;
  const none = await waitForConn({ read: async () => null, sleep: async (ms) => { t += ms; }, now: () => t });
  assert.equal(none, null); assert.ok(t >= 5000 && t <= 5050);
});

test('connectHost：成功握手、逾時、結束碼 3、bad-secret 的退化原因', async () => {
  const mk = (over = {}) => {
    const ch = fakeChannel(); const files = { conn: { pipe: 'PIPE' }, secret: 'S3CR3T' };
    const deps = { hostId: 'abcdef012345', readConn: async () => files.conn, readSecret: async () => files.secret,
      connect: async (pipe) => { assert.equal(pipe, 'PIPE'); return ch; }, sleep: async () => {}, ...over };
    return { ch, deps };
  };
  // 成功
  let { ch, deps } = mk();
  const p1 = connectHost(deps);
  await new Promise((r) => setImmediate(r));
  const hs = ch.sent[0];
  assert.deepEqual([hs.t, hs.secret, hs.role, hs.protocol], ['handshake', 'S3CR3T', 'server', 1]);
  ch.feed({ t: 'handshake-reply', ok: true, protocol: 1, hostId: 'abcdef012345', pid: 9 });
  const ok = await p1; assert.equal(ok.ok, true); assert.equal(typeof ok.client.spawnFn, 'function');
  // 握手逾時 3 秒
  ({ ch, deps } = mk({ handshakeMs: 20 }));
  const r2 = await connectHost(deps); assert.deepEqual([r2.ok, r2.reason], [false, 'handshake-timeout']); assert.equal(ch.closed, true);
  // 連線檔始終不出現
  ({ deps } = mk({ readConn: async () => null, now: (() => { let t = 0; return () => (t += 100); })() }));
  const r3 = await connectHost(deps); assert.deepEqual([r3.ok, r3.reason], [false, 'ready-timeout']);
  // 子行程以 3 結束
  ({ deps } = mk({ readConn: async () => null, exitInfo: () => ({ code: 3 }) }));
  const r4 = await connectHost(deps); assert.deepEqual([r4.ok, r4.reason], [false, 'no-pty']);
  // 被拒
  ({ ch, deps } = mk());
  const p5 = connectHost(deps); await new Promise((r) => setImmediate(r));
  ch.feed({ t: 'handshake-reply', ok: false, reason: 'bad-secret', protocol: 1 });
  const r5 = await p5; assert.deepEqual([r5.ok, r5.reason], [false, 'bad-secret']);
});

test('startPtyHost：主機行程啟動失敗（非同步 error 事件）轉成 { ok:false }，不丟出未處理的 error', async () => {
  const child = new EventEmitter();
  const launch = () => ({ hostId: 'e1', child });
  const r = await startPtyHost({
    launch, readyMs: 2000,
    connect: (o) => connectHost({ ...o, readConn: async () => null, sleep: async () => { child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })); } }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'host-exited');
});

test('關閉分頁：TermManager.kill 對主機送 remove（PTY 已自行結束也送），代理從清單移除', () => {
  const ch = fakeChannel();
  let n = 0;
  const client = createHostClient({ channel: ch, idGen: () => `h${++n}` });
  const tm = new TermManager({ spawnFn: client.spawnFn, onEvent: () => {} });
  const a = tm.start({ cwd: process.cwd(), shell: true, agent: undefined });
  const b = tm.start({ cwd: process.cwd(), shell: true, agent: undefined });
  ch.feed({ t: 'exit', id: b.id, exitCode: 0 }); // b 自己結束了，分頁還開著
  assert.equal(b.alive, false);
  tm.kill(a.id); tm.kill(b.id);
  const removes = ch.sent.filter((m) => m.t === 'remove').map((m) => m.id);
  assert.deepEqual(removes, [a.id, b.id]);
  assert.ok(!ch.sent.some((m) => m.t === 'kill'), 'remove 由主機負責收掉 PTY，不另送 kill');
  assert.equal(client.proxies.has(a.id), false); assert.equal(client.proxies.has(b.id), false);
  assert.equal(P.canSend('remove', { role: 'server', compatible: true }), true);
});

test('關閉分頁：移除代理前先結束待回覆的快照請求，移除後的快照請求立即回快取', async () => {
  const ch = fakeChannel();
  const client = createHostClient({ channel: ch, idGen: () => 'h1' });
  const p = client.spawnFn('sh', [], {});
  ch.feed({ t: 'snapshot', id: 'h1', text: 'old', seq: 3 });
  let pending = p.snapshotSeq(); // 主機還沒回
  p.remove();
  assert.deepEqual(await pending, { text: 'old', seq: 3 }, '待回覆的請求以最近快取結束');
  const before = ch.sent.filter((m) => m.t === 'snapshot').length;
  assert.deepEqual(await p.snapshotSeq(), { text: 'old', seq: 3 });
  assert.equal(ch.sent.filter((m) => m.t === 'snapshot').length, before, '移除後不再向主機要快照');
});

test('快取退路回傳的 seq 是那份快照的 seq，不是之後輸出的 seq', async () => {
  const ch = fakeChannel();
  const client = createHostClient({ channel: ch, idGen: () => 'h1' });
  const p = client.spawnFn('sh', [], {});
  ch.feed({ t: 'snapshot', id: 'h1', text: 'A', seq: 1 });
  const pending = p.snapshotSeq(); // 主機還沒回
  ch.feed({ t: 'out', id: 'h1', data: 'B', seq: 2 });
  ch.drop();
  assert.deepEqual(await pending, { text: 'A', seq: 1 }, '斷線退路：快照文字配快照序號');
  assert.deepEqual(await p.snapshotSeq(), { text: 'A', seq: 1 }, '斷線後的請求也一樣');
});

test('領養已結束的終端時還原主機保存的結束碼', () => {
  const ch = fakeChannel();
  const client = createHostClient({ channel: ch, idGen: () => 'x' });
  let got = null;
  client.list().then((terms) => { got = terms; });
  ch.feed({ t: 'list', terms: [{ id: 'd1', meta: { cwd: '/' }, alive: false, exitCode: 7, lastOutAt: 0, seq: 0 }] });
  return Promise.resolve().then(() => {
    assert.ok(got, 'list 有回');
    let ev = null;
    got[0].proxy.onExit((e) => { ev = e; });
    assert.equal(ev && ev.exitCode, 7);
    const tm = new TermManager({ spawnFn: () => { throw new Error('不該 spawn'); } });
    const [t] = tm.adopt(got);
    assert.equal(t.exitCode, 7, 'TermManager.adopt 還原結束碼');
  });
});
