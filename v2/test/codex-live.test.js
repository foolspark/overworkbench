// codex 的即時狀態：假 app-server（unix socket 上的 WebSocket）驗 createLiveWatch 與狀態對應
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { WebSocketServer } from 'ws';
import { createLiveWatch, parseStatus } from '../core/agents/codex/live.js';
import { tabState, waitingTitle } from '../web/js/livestate-map.js';
import { liveCount } from '../core/cliquery.js';
import { listenLocal } from '../server/badport.js';

test('Windows proxy：連不上時重試間隔遞增；開新分頁立即再試', { timeout: 10000 }, async () => {
  let attempts = 0;
  const w = createLiveWatch({ platform: 'win32', getBin: async () => { attempts++; return null; }, pollMs: 20, onChange: () => assert.fail('不應收到狀態') });
  try {
    w.track('a'); w.start();
    await new Promise((r) => setTimeout(r, 800));
    assert.ok(attempts >= 3 && attempts <= 8, `800ms 內試了 ${attempts} 次`);
    const before = attempts;
    w.track('b');
    assert.equal(attempts, before + 1);
  } finally { w.stop(); }
});

test('Windows proxy：卡住或指令不存在會重試，stop 後無殘留子行程', { timeout: 10000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-proxy-timeout-'));
  const mute = path.join(dir, 'mute.cjs');
  fs.writeFileSync(mute, 'setInterval(()=>{},1000)');
  const until = async (pred) => { const end = Date.now() + 3000; while (!pred()) { if (Date.now() > end) throw new Error('proxy 重試／清理逾時'); await new Promise((r) => setTimeout(r, 10)); } };
  try {
    for (const bin of [mute, path.join(dir, 'missing.exe')]) {
      let attempts = 0;
      const baseline = liveCount();
      const w = createLiveWatch({ platform: 'win32', getBin: async () => { attempts++; return bin; }, pollMs: 30, timeoutMs: 80,
        onChange: () => assert.fail('卡住或不存在的 proxy 不應回報 live') });
      try { w.track('a'); w.start(); await until(() => attempts >= 2); }
      finally { w.stop(); }
      await until(() => liveCount() === baseline);
      const stoppedAt = attempts;
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(attempts, stoppedAt, 'stop 後不再重試');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Windows proxy：不存在的 socket 路徑也交給 CLI；idle → 等你回答 → 等你授權 → 關閉清空，且不回應授權請求', { timeout: 10000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-proxy-'));
  const bin = path.join(dir, 'proxy.cjs');
  // 假 CLI 只轉傳 bytes，實際 HTTP upgrade 與 WebSocket 由 ws 處理。
  fs.writeFileSync(bin, `const net=require('node:net');
if(JSON.stringify(process.argv.slice(2,5))!==JSON.stringify(['app-server','proxy','--sock']))process.exit(2);
const s=net.connect(Number(process.argv[5]),'127.0.0.1',()=>{process.stdin.pipe(s);s.pipe(process.stdout)});
s.on('error',()=>process.exit(1));s.on('close',()=>process.exit(0));`);
  const server = http.createServer(), wss = new WebSocketServer({ server });
  let peer;
  const methods = [], got = [];
  wss.on('connection', (ws) => {
    peer = ws;
    ws.on('message', (data) => {
      const m = JSON.parse(data); methods.push(m.method || 'response');
      if (m.id) ws.send(JSON.stringify({ id: m.id, result: m.method === 'thread/read' ? { thread: { status: { type: 'idle' } } } : {} }));
    });
  });
  await listenLocal(server, 0); // CC-87
  const w = createLiveWatch({ platform: 'win32', getBin: async () => bin, socketPath: () => String(server.address().port), pollMs: 60000,
    onChange: (id, v) => got.push([id, v]) });
  const until = async (pred) => { const end = Date.now() + 4000; while (!pred()) { if (Date.now() > end) throw new Error('proxy 狀態未到達'); await new Promise((r) => setTimeout(r, 10)); } };
  const notify = (flag) => peer.send(JSON.stringify({ method: 'thread/status/changed', params: { threadId: 'a', status: { type: 'active', activeFlags: [flag] } } }));
  try {
    w.track('a');
    assert.equal(peer, undefined, '尚未 start 不開代理');
    w.start(); await until(() => got.length === 1);
    assert.equal(w.get('a').status, 'idle');
    notify('waitingOnUserInput'); await until(() => got.length === 2);
    assert.equal(tabState({ alive: true, live: w.get('a') }), 'waiting');
    assert.equal(waitingTitle(w.get('a')), '等你回答');
    notify('waitingOnApproval'); await until(() => got.length === 3);
    assert.equal(waitingTitle(w.get('a')), '等你授權');
    peer.send(JSON.stringify({ id: 'approval', method: 'item/commandExecution/requestApproval', params: {} }));
    w.stop();
    assert.equal(w.get('a'), null);
    await until(() => wss.clients.size === 0);
    assert.deepEqual(methods, ['initialize', 'initialized', 'thread/read']);
  } finally {
    w.stop(); for (const ws of wss.clients) ws.terminate();
    await new Promise((r) => wss.close(r)); await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Windows proxy：偵測 CLI 途中停用，不得在稍後開出代理', async () => {
  let resolveBin;
  const w = createLiveWatch({ platform: 'win32', getBin: () => new Promise((r) => { resolveBin = r; }), onChange: () => assert.fail('不應收到狀態') });
  w.track('a'); w.start(); w.stop(); resolveBin('does-not-exist.exe');
  await new Promise((r) => setImmediate(r));
  assert.equal(w.get('a'), null);
});

test('ThreadStatus 對應', () => {
  const of = (s) => { const v = parseStatus(s); return v && [v.status, v.raw]; };
  assert.deepEqual(of({ type: 'idle' }), ['idle', 'idle']);
  assert.deepEqual(of({ type: 'active', activeFlags: [] }), ['busy', 'active']);
  assert.deepEqual(of({ type: 'active', activeFlags: ['waitingOnApproval'] }), ['waiting', 'waitingOnApproval']);
  assert.deepEqual(of({ type: 'active', activeFlags: ['waitingOnUserInput'] }), ['waiting', 'waitingOnUserInput']);
  assert.deepEqual(of({ type: 'systemError' }), [null, 'systemError']);
  assert.equal(of({ type: 'notLoaded' }), null);
  assert.equal(of(undefined), null);
});

// unix socket 路徑有長度上限（macOS 104），不用 os.tmpdir()
test('追蹤：讀目前狀態、收通知、只理追蹤中的 thread、斷線清掉', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync('/tmp/cclx-'), sock = path.join(dir, 's');
  const server = http.createServer(), wss = new WebSocketServer({ server });
  const methods = [];
  let peer, status = { type: 'idle' };
  wss.on('connection', (ws) => {
    peer = ws;
    ws.on('message', (d) => {
      const m = JSON.parse(d); methods.push(m.method);
      if (m.id) ws.send(JSON.stringify({ id: m.id, result: m.method === 'thread/read' ? { thread: { status } } : {} }));
    });
  });
  await new Promise((r) => server.listen(sock, r));
  const got = [];
  let wake = () => {};
  const w = createLiveWatch({ socketPath: () => sock, pollMs: 60000, onChange: (id, v) => { got.push([id, v?.status ?? null]); wake(); } });
  const until = async (n) => { while (got.length < n) await new Promise((r) => { wake = r; }); };
  const notify = (threadId, s) => peer.send(JSON.stringify({ method: 'thread/status/changed', params: { threadId, status: s } }));
  try {
    w.start();
    w.track('a');
    await until(1);
    notify('other', { type: 'active', activeFlags: [] });
    notify('a', { type: 'active', activeFlags: ['waitingOnApproval'] });
    await until(2);
    peer.terminate();
    await until(3);
    assert.deepEqual(got, [['a', 'idle'], ['a', 'waiting'], ['a', null]]);
    assert.deepEqual([...new Set(methods)], ['initialize', 'initialized', 'thread/read']);
  } finally {
    w.stop(); wss.close(); server.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});

// daemon 卡住：initialize 不回、thread/read 不回。不能永遠卡在「連著但沒準備好」，也不能每輪多塞一個等回應的請求
test('卡住的 daemon：initialize 不回 → 逾時斷線並重連；thread/read 不回 → 同一 thread 不重複問、逾時斷線推 null', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync('/tmp/cclx-'), sock = path.join(dir, 's');
  const server = http.createServer(), wss = new WebSocketServer({ server });
  let conns = 0, mode = 'mute-init';
  const reads = [];
  wss.on('connection', (ws) => {
    conns++;
    ws.on('message', (d) => {
      const m = JSON.parse(d);
      if (m.method === 'initialize' && mode === 'mute-init') return;
      if (m.method === 'thread/read') { reads.push(m.params.threadId); if (mode === 'mute-read') return; }
      if (m.id) ws.send(JSON.stringify({ id: m.id, result: m.method === 'thread/read' ? { thread: { status: { type: 'idle' } } } : {} }));
    });
  });
  await new Promise((r) => server.listen(sock, r));
  const got = [];
  let readsAtNull = -1;
  const w = createLiveWatch({ socketPath: () => sock, pollMs: 50, timeoutMs: 200, onChange: (id, v) => { got.push([id, v?.status ?? null]); if (!v) readsAtNull = reads.length; } });
  const until = async (pred, ms = 3000) => { const end = Date.now() + ms; while (!pred()) { if (Date.now() > end) throw new Error('等不到：' + JSON.stringify({ conns, got, reads })); await new Promise((r) => setTimeout(r, 20)); } };
  try {
    w.start();
    w.track('a');
    await until(() => conns >= 2); // 第一條連線 initialize 沒回：逾時後重連
    mode = 'ok';
    await until(() => got.length === 1);
    assert.deepEqual(got, [['a', 'idle']]);
    mode = 'mute-read';
    const n = reads.length;
    await until(() => got.length === 2); // 輪詢問了不回 → 逾時斷線推 null
    assert.deepEqual(got[1], ['a', null]);
    assert.equal(readsAtNull - n, 1, '上一次還沒回就不再問同一個 thread（逾時前約有 4 輪輪詢）');
  } finally {
    w.stop(); wss.close(); server.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});
