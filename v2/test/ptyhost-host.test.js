// T-035 S2：PTY 主機行程本體。假 PTY 注入、拋棄式 CC_HOME；每個測試都在 finally 收掉主機。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startHost } from '../ptyhost/host.js';
import { PROTOCOL_VERSION, encode, decode } from '../ptyhost/protocol.js';

const HOST_JS = fileURLToPath(new URL('../ptyhost/host.js', import.meta.url));
let n = 0;
const tmp = () => { const d = path.join(process.env.CC_HOME, `ph-${process.pid}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };

function fakePty() {
  const ptys = [];
  const spawn = (bin, args, opts) => {
    let dataCb = () => {}, exitCb = () => {};
    const p = { pid: 1000 + ptys.length, bin, args, opts, written: [], killed: 0,
      onData: (f) => { dataCb = f; }, onExit: (f) => { exitCb = f; },
      write: (d) => p.written.push(d), resize: () => {}, kill: () => { p.killed++; exitCb({ exitCode: 0 }); },
      emit: (d) => dataCb(d) };
    ptys.push(p);
    return p;
  };
  return { spawn, ptys };
}

// 連線小幫手：收 NDJSON 訊息；next(pred) 等到符合的訊息
function dial(pipe) {
  const sock = net.connect(pipe);
  const msgs = []; const waiters = []; let buf = ''; let closed = false;
  const pump = () => { for (const w of [...waiters]) { const i = msgs.findIndex(w.pred); if (i >= 0) { waiters.splice(waiters.indexOf(w), 1); w.res(msgs.splice(i, 1)[0]); } } };
  sock.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = decode(buf.slice(0, i)); buf = buf.slice(i + 1); if (m) msgs.push(m); } pump(); });
  const closedP = new Promise((r) => sock.on('close', () => { closed = true; r(); }));
  sock.on('error', () => {});
  const connected = new Promise((r) => sock.once('connect', r));
  return {
    sock, msgs, closedP, connected, isClosed: () => closed,
    send: (m) => sock.write(encode(m) + '\n'),
    next: (pred = () => true, ms = 3000) => new Promise((res, rej) => { waiters.push({ pred, res }); pump(); setTimeout(() => rej(new Error('timeout waiting message')), ms).unref(); }),
  };
}
const hs = (secret, extra = {}) => ({ t: 'handshake', protocol: PROTOCOL_VERSION, secret, role: 'server', ...extra });

test('AC3.1 未認證或秘密錯誤的連線被拒', async () => {
  const dir = tmp();
  const fp = fakePty();
  const host = await startHost({ hostId: 'a1b2c3d4e5f6', ptySpawn: fp.spawn, dir, logDir: path.join(dir, 'log') });
  const conns = [];
  try {
    const secret = fs.readFileSync(host.secretFile, 'utf8');
    assert.match(secret, /^[0-9a-f]{64}$/);
    // (a) 第一則直接送 spawn：關閉且沒收到回應
    const a = dial(host.pipe); conns.push(a); await a.connected;
    a.send({ t: 'spawn', id: 'x', bin: 'node', args: [], cwd: dir, env: {}, cols: 80, rows: 24, meta: {} });
    await a.closedP;
    assert.equal(a.msgs.length, 0);
    // (b) secret 錯誤
    const b = dial(host.pipe); conns.push(b); await b.connected;
    b.send(hs('0'.repeat(64)));
    const rb = await b.next((m) => m.t === 'handshake-reply');
    assert.equal(rb.ok, false); assert.equal(rb.reason, 'bad-secret');
    await b.closedP;
    // (c) 正確
    const c = dial(host.pipe); conns.push(c); await c.connected;
    c.send(hs(secret));
    const rc = await c.next((m) => m.t === 'handshake-reply');
    assert.equal(rc.ok, true); assert.equal(rc.hostId, host.hostId);
    c.send({ t: 'list' });
    const l = await c.next((m) => m.t === 'list');
    assert.equal(l.terms.length, 0);
    assert.equal(fp.ptys.length, 0);
    // 握手檢查順序：已有 server 時，第二條 server 秘密正確 → busy；秘密錯誤 → 仍是 bad-secret
    const d = dial(host.pipe); conns.push(d); await d.connected;
    d.send(hs(secret, { protocol: PROTOCOL_VERSION + 1 }));
    assert.equal((await d.next((m) => m.t === 'handshake-reply')).reason, 'busy');
    const e = dial(host.pipe); conns.push(e); await e.connected;
    e.send(hs('f'.repeat(64)));
    assert.equal((await e.next((m) => m.t === 'handshake-reply')).reason, 'bad-secret');
  } finally {
    for (const c of conns) c.sock.destroy();
    await host.close();
  }
});

test('AC3.3 主機原樣保存 meta 並為 out 與 snapshot 標 seq', async () => {
  const dir = tmp();
  const fp = fakePty();
  const host = await startHost({ hostId: 'b1b2c3d4e5f6', ptySpawn: fp.spawn, dir, logDir: path.join(dir, 'log') });
  let c;
  try {
    c = dial(host.pipe); await c.connected;
    c.send(hs(fs.readFileSync(host.secretFile, 'utf8')));
    assert.equal((await c.next((m) => m.t === 'handshake-reply')).ok, true);
    c.send({ t: 'spawn', id: 't1', bin: 'node', args: [], cwd: dir, env: {}, cols: 80, rows: 24, meta: { sessionId: null, title: 'a' } });
    await c.next((m) => m.t === 'pid');
    c.send({ t: 'meta-update', id: 't1', patch: { sessionId: 's1', pid: 42 } });
    const p = fp.ptys[0];
    p.emit('one'); p.emit('two'); p.emit('three');
    const outs = [];
    for (let i = 0; i < 3; i++) outs.push(await c.next((m) => m.t === 'out'));
    assert.deepEqual(outs.map((o) => o.data), ['one', 'two', 'three']);
    assert.ok(outs[0].seq < outs[1].seq && outs[1].seq < outs[2].seq);
    c.send({ t: 'list' });
    const l = await c.next((m) => m.t === 'list');
    assert.equal(l.terms[0].meta.sessionId, 's1'); assert.equal(l.terms[0].meta.pid, 42); assert.equal(l.terms[0].meta.title, 'a');
    assert.equal(l.terms[0].seq, outs[2].seq); assert.equal(l.terms[0].alive, true); assert.ok(Number.isInteger(l.terms[0].lastOutAt));
    c.send({ t: 'snapshot', id: 't1' });
    const s = await c.next((m) => m.t === 'snapshot');
    assert.equal(s.seq, outs[2].seq); assert.equal(typeof s.text, 'string');
    // 失敗路徑：cwd 不存在、spawn 丟例外
    c.send({ t: 'spawn', id: 't2', bin: 'node', args: [], cwd: path.join(dir, 'nope'), env: {}, cols: 80, rows: 24, meta: {} });
    const ex = await c.next((m) => m.t === 'exit' && m.id === 't2');
    assert.equal(ex.exitCode, -1); assert.equal(ex.error, 'cwd-missing');
  } finally {
    if (c) c.sock.destroy();
    await host.close();
  }
});

test('AC2.1 主機入口的 import 閉包不含業務模組', () => {
  const root = path.dirname(path.dirname(HOST_JS));
  const seen = new Set(); const bad = []; const ext = new Set();
  const walk = (file) => {
    if (seen.has(file)) return; seen.add(file);
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)) {
      const s = m[1];
      if (s.startsWith('node:')) continue;
      if (s.startsWith('.')) { walk(path.resolve(path.dirname(file), s)); continue; }
      ext.add(s);
    }
  };
  walk(HOST_JS);
  const rel = [...seen].map((f) => path.relative(root, f).replace(/\\/g, '/'));
  for (const r of rel) if (!['ptyhost/host.js', 'ptyhost/protocol.js', 'core/paths.js', 'core/termmirror.js'].includes(r)) bad.push(r);
  assert.deepEqual(bad, [], `不允許的 import：${bad}`);
  for (const e of ext) assert.ok(e === '@lydell/node-pty' || e.startsWith('@xterm/'), `外部模組 ${e}`);
});

test('主機載不到 node-pty：不建任何檔、結束碼 3', () => {
  const dir = tmp();
  const home = path.join(dir, 'home'); fs.mkdirSync(home);
  const r = spawnSync(process.execPath, [HOST_JS, '--cc-ptyhost', '--cc-ptyhost-id=c1b2c3d4e5f6'], {
    env: { ...process.env, CC_HOME: home, CC_PTYHOST_PTY_MODULE: path.join(dir, 'missing.mjs') }, timeout: 20000,
  });
  assert.equal(r.status, 3);
  assert.equal(fs.existsSync(path.join(home, 'cc-client', 'ptyhost')), false);
});

test('跨 chunk 的 UTF-8 字元完整送進 PTY', async () => {
  const dir = tmp();
  const fp = fakePty();
  const host = await startHost({ hostId: 'c9b2c3d4e5f6', ptySpawn: fp.spawn, dir, logDir: path.join(dir, 'log') });
  let c;
  try {
    c = dial(host.pipe); await c.connected;
    c.send(hs(fs.readFileSync(host.secretFile, 'utf8')));
    assert.equal((await c.next((m) => m.t === 'handshake-reply')).ok, true);
    c.send({ t: 'spawn', id: 't1', bin: 'node', args: [], cwd: dir, env: {}, cols: 80, rows: 24, meta: {} });
    await c.next((m) => m.t === 'pid');
    const raw = Buffer.from(encode({ t: 'write', id: 't1', data: '中' }) + '\n', 'utf8');
    const cut = raw.indexOf(Buffer.from('中')) + 1; // 切在「中」的第一個 byte 後
    c.sock.write(raw.subarray(0, cut));
    await new Promise((r) => setTimeout(r, 80));
    c.sock.write(raw.subarray(cut));
    for (let i = 0; i < 50 && !fp.ptys[0].written.length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(fp.ptys[0].written, ['中']);
  } finally {
    if (c) c.sock.destroy();
    await host.close();
  }
});

test('remove：主機刪掉終端紀錄並釋放鏡像（已結束的也一樣），活著的先收掉 PTY', async () => {
  const dir = tmp();
  const fp = fakePty();
  const host = await startHost({ hostId: 'd9b2c3d4e5f6', ptySpawn: fp.spawn, dir, logDir: path.join(dir, 'log') });
  let c;
  try {
    c = dial(host.pipe); await c.connected;
    c.send(hs(fs.readFileSync(host.secretFile, 'utf8')));
    assert.equal((await c.next((m) => m.t === 'handshake-reply')).ok, true);
    for (const id of ['t1', 't2', 't3']) {
      c.send({ t: 'spawn', id, bin: 'node', args: [], cwd: dir, env: {}, cols: 80, rows: 24, meta: {} });
      await c.next((m) => m.t === 'pid' && m.id === id);
    }
    c.send({ t: 'kill', id: 't1' }); await c.next((m) => m.t === 'exit' && m.id === 't1'); // t1 已結束、分頁還在
    c.send({ t: 'remove', id: 't1' });
    c.send({ t: 'remove', id: 't2' });
    c.send({ t: 'list' });
    const l = await c.next((m) => m.t === 'list');
    assert.deepEqual(l.terms.map((x) => x.id), ['t3']);
    assert.equal(host.terms.size, 1);
    assert.equal(fp.ptys[1].killed, 1, '活著的 t2 被收掉');
  } finally {
    if (c) c.sock.destroy();
    await host.close();
  }
});

test('remove 後還沒退出的 PTY 仍受收尾管理：kill-all-and-wait 再收一次、計入 pending（非 Windows 補 SIGKILL）', async () => {
  const dir = tmp();
  const ptys = [];
  const spawn = () => { // 不理會第一次（無訊號）kill 的 PTY；只有 SIGKILL 才結束
    let exitCb = () => {};
    const p = { pid: 2000 + ptys.length, signals: [], onData() {}, onExit: (f) => { exitCb = f; }, write() {}, resize() {},
      kill: (sig) => { p.signals.push(sig ?? null); if (sig === 'SIGKILL') exitCb({ exitCode: null, signal: 9 }); } };
    ptys.push(p); return p;
  };
  const host = await startHost({ hostId: 'e9b2c3d4e5f6', ptySpawn: spawn, dir, logDir: path.join(dir, 'log') });
  let c;
  try {
    c = dial(host.pipe); await c.connected;
    c.send(hs(fs.readFileSync(host.secretFile, 'utf8')));
    assert.equal((await c.next((m) => m.t === 'handshake-reply')).ok, true);
    c.send({ t: 'spawn', id: 't1', bin: 'node', args: [], cwd: dir, env: {}, cols: 80, rows: 24, meta: {} });
    await c.next((m) => m.t === 'pid' && m.id === 't1');
    c.send({ t: 'remove', id: 't1' });
    c.send({ t: 'list' });
    assert.deepEqual((await c.next((m) => m.t === 'list')).terms, [], '已關閉的分頁不再被領養');
    assert.deepEqual(ptys[0].signals, [null]);
    c.send({ t: 'kill-all-and-wait' });
    const k = await c.next((m) => m.t === 'killed');
    assert.ok(ptys[0].signals.length >= 2, `收尾時再送一次 kill：${JSON.stringify(ptys[0].signals)}`);
    if (process.platform === 'win32') assert.equal(k.pending, 1, 'Windows 不補 SIGKILL：仍算進 pending');
    else { assert.ok(ptys[0].signals.includes('SIGKILL')); assert.equal(k.pending, 0); }
  } finally {
    if (c) c.sock.destroy();
    await host.close();
  }
});

test('收尾開始後既有連線送來的 spawn 被拒：不建 PTY、回 exit host-exiting', async () => {
  const dir = tmp();
  const ptys = [];
  const spawn = () => { // 只有 SIGKILL 才結束：收尾會停在等 onExit 的階段
    let exitCb = () => {};
    const p = { pid: 3000 + ptys.length, onData() {}, onExit: (f) => { exitCb = f; }, write() {}, resize() {},
      kill: (sig) => { if (sig === 'SIGKILL') exitCb({ exitCode: null, signal: 9 }); } };
    ptys.push(p); return p;
  };
  const host = await startHost({ hostId: 'f9b2c3d4e5f6', ptySpawn: spawn, dir, logDir: path.join(dir, 'log') });
  let c;
  try {
    c = dial(host.pipe); await c.connected;
    c.send(hs(fs.readFileSync(host.secretFile, 'utf8')));
    assert.equal((await c.next((m) => m.t === 'handshake-reply')).ok, true);
    c.send({ t: 'spawn', id: 't1', bin: 'node', args: [], cwd: dir, env: {}, cols: 80, rows: 24, meta: {} });
    await c.next((m) => m.t === 'pid' && m.id === 't1');
    c.send({ t: 'kill-all-and-wait' });
    for (let i = 0; i < 100 && !host.info.exiting; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(host.info.exiting, true);
    c.send({ t: 'spawn', id: 't2', bin: 'node', args: [], cwd: dir, env: {}, cols: 80, rows: 24, meta: {} });
    const ex = await c.next((m) => m.t === 'exit' && m.id === 't2');
    assert.equal(ex.exitCode, -1); assert.equal(ex.error, 'host-exiting');
    assert.equal(ptys.length, 1, '收尾期間不再建 PTY');
  } finally {
    if (c) c.sock.destroy();
    await host.close();
  }
});

test('list 保留已結束終端的結束碼，resize 後 meta 的欄列同步更新', async () => {
  const dir = tmp();
  const fp = fakePty();
  const host = await startHost({ hostId: 'e1b2c3d4e5f6', ptySpawn: fp.spawn, dir, logDir: path.join(dir, 'log') });
  let c;
  try {
    c = dial(host.pipe); await c.connected;
    c.send(hs(fs.readFileSync(host.secretFile, 'utf8')));
    assert.equal((await c.next((m) => m.t === 'handshake-reply')).ok, true);
    c.send({ t: 'spawn', id: 'r1', bin: 'node', args: [], cwd: dir, env: {}, cols: 80, rows: 24, meta: { cols: 80, rows: 24 } });
    c.send({ t: 'spawn', id: 'x1', bin: 'node', args: [], cwd: dir, env: {}, cols: 80, rows: 24, meta: {} });
    await c.next((m) => m.t === 'pid' && m.id === 'r1');
    await c.next((m) => m.t === 'pid' && m.id === 'x1');
    c.send({ t: 'resize', id: 'r1', cols: 120, rows: 40 });
    c.send({ t: 'kill', id: 'x1' }); // 假 PTY 以結束碼 0 結束
    assert.equal((await c.next((m) => m.t === 'exit' && m.id === 'x1')).exitCode, 0);
    c.send({ t: 'list' });
    const l = await c.next((m) => m.t === 'list');
    const r1 = l.terms.find((t) => t.id === 'r1');
    assert.equal(r1.meta.cols, 120); assert.equal(r1.meta.rows, 40);
    const x1 = l.terms.find((t) => t.id === 'x1');
    assert.equal(x1.alive, false);
    assert.equal(x1.exitCode, 0, '已結束的終端帶結束碼');
  } finally {
    if (c) c.sock.destroy();
    await host.close();
  }
});

test('連線檔寫入序列化：server 連線快速進出後連線檔仍是完整 JSON', async () => {
  const dir = tmp();
  const fp = fakePty();
  const host = await startHost({ hostId: 'f1b2c3d4e5f6', ptySpawn: fp.spawn, dir, logDir: path.join(dir, 'log') });
  try {
    const secret = fs.readFileSync(host.secretFile, 'utf8');
    for (let i = 0; i < 15; i++) {
      const c = dial(host.pipe); await c.connected;
      c.send(hs(secret, { pid: process.pid }));
      await c.next((m) => m.t === 'handshake-reply');
      c.sock.destroy(); await c.closedP;
    }
    await new Promise((r) => setTimeout(r, 300));
    const info = JSON.parse(fs.readFileSync(host.connFile, 'utf8'));
    assert.equal(info.serverPid, null, '最後一次斷線的狀態寫進連線檔');
    await host.close();
    const logTxt = fs.existsSync(path.join(dir, 'log')) ? fs.readdirSync(path.join(dir, 'log')).map((f) => fs.readFileSync(path.join(dir, 'log', f), 'utf8')).join('') : '';
    assert.ok(!/conn file/.test(logTxt), `連線檔寫入不該失敗：${logTxt}`);
  } finally { await host.close(); }
});
