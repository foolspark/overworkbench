// T-036 S3：WS 協定抽成 wshub.js 之後的結構守門（行為由 ws-sequence／ws-edge 等整合測試守）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';

const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8');

test('AC1.1 wshub 匯出 createWsHub、clients 只有一份且 index.js 不再定義 WS 協定', async () => {
  const mod = await import('../server/wshub.js');
  assert.equal(typeof mod.createWsHub, 'function');
  const hub = mod.createWsHub({ clients: new Set(), get terms() { throw new Error('建立時不該讀 terms'); }, index: {}, token: 't', isLocal: () => true, ptyInfo: {}, findConv: async () => null });
  for (const k of ['wss', 'send', 'broadcast', 'toAttached', 'acceptWs', 'wsAuthorized']) assert.ok(k in hub, `回傳物件含 ${k}`);
  assert.equal(typeof hub.wss.on, 'function');
  assert.equal(hub.wsAuthorized({ url: '/ws?token=t' }), true);
  assert.equal(hub.wsAuthorized({ url: '/ws?token=x' }), false);
  assert.equal(hub.wsAuthorized({ url: '/api?token=t' }), false);
  hub.wss.close();

  const idx = read('../server/index.js');
  const ws = read('../server/wshub.js');
  assert.doesNotMatch(idx, /wss\.on\('connection'/, 'index.js 不含 wss.on(\'connection\'');
  assert.doesNotMatch(idx, /(const|let|function)\s+replayTo\b/, 'index.js 不含 replayTo 的函式定義');
  assert.equal((idx.match(/const clients = new Set\(\)/g) || []).length, 1, 'index.js 的 clients 恰一份');
  assert.doesNotMatch(ws, /clients\s*=\s*new Set\(/, 'wshub.js 不自己建 clients');
  assert.match(idx, /createWsHub\(/, 'index.js 注入 createWsHub');
});

test('AC1.1 send／broadcast／toAttached 只對該送的連線送，壞連線不丟例外', async () => {
  const { createWsHub } = await import('../server/wshub.js');
  const clients = new Set();
  const hub = createWsHub({ clients, terms: {}, index: {}, token: 't', isLocal: () => true, ptyInfo: {}, findConv: async () => null });
  const mk = (attached) => { const got = []; const ws = Object.assign(new EventEmitter(), { send: (s) => got.push(JSON.parse(s)) }); return { c: { ws, attached: new Set(attached) }, got }; };
  const a = mk(['T1']), b = mk([]), bad = { ws: { send() { throw new Error('closed'); } }, attached: new Set(['T1']) };
  clients.add(a.c); clients.add(b.c); clients.add(bad);
  hub.broadcast({ t: 'x' });
  hub.toAttached('T1', { t: 'y' });
  assert.deepEqual(a.got, [{ t: 'x' }, { t: 'y' }]);
  assert.deepEqual(b.got, [{ t: 'x' }]);
  hub.wss.close();
});

// 基準 e6bc557 的 mount* 出現順序（18 組；S9 合併帳號路由時在同一個 commit 刪掉 mountAgentAccount）
const BASE_MOUNTS = ['mountConversations', 'mountKnowledge', 'mountMisc', 'mountAccount', 'mountAgentAccount', 'mountIssues', 'mountHandoffFull', 'mountGit', 'mountNotes', 'mountView', 'mountPlugins', 'mountFeedback', 'mountSpec', 'mountGrill', 'mountRemote', 'mountUpdate', 'mountQuota', 'mountAgents'];

test('AC3.1 start 回傳 12 鍵、bootTimings 8 鍵不變，組裝入口不 import electron 且不超過 520 行', () => {
  const idx = read('../server/index.js');
  const ELECTRON = /from ['"]electron['"]|require\(['"]electron['"]\)|import\(['"]electron['"]\)/;
  for (const f of ['../server/index.js', '../server/wshub.js', '../server/watchhub.js']) assert.doesNotMatch(read(f), ELECTRON, `${f} 不 import electron`);
  assert.ok(idx.split('\n').length <= 520, `index.js ${idx.split('\n').length} 行，上限 520（固定，不得放寬）`);

  const ret = idx.match(/\n\s*return \{ (url, hasPty[^}]*)\};/);
  assert.ok(ret, '找得到 start() 的回傳物件');
  const keys = ret[1].split(',').map((s) => s.trim().split(':')[0].trim()).filter(Boolean);
  assert.deepEqual(keys, ['url', 'hasPty', 'server', 'shutdown', 'token', 'remote', 'busyTerms', 'titled', 'terms', 'termMgr', 'killTerm', 'bootTimings']);

  const bt = new Set([...idx.matchAll(/bootTimings\.(\w+)\s*=/g)].map((m) => m[1]));
  for (const m of idx.matchAll(/timed\('(\w+)'/g)) bt.add(m[1]);
  assert.deepEqual([...bt].sort(), ['firstRun', 'listen', 'migrate', 'pins', 'pty', 'remote', 'settings', 'total']);

  const mounts = [...idx.matchAll(/^\s*(mount[A-Z]\w*)\(/gm)].map((m) => m[1]);
  assert.deepEqual(mounts, BASE_MOUNTS);

  const sd = idx.slice(idx.indexOf('const shutdown = '));
  assert.ok(sd.indexOf('storeWatch.close()') > 0 && sd.indexOf('storeWatch.close()') < sd.indexOf('flushWithTimeout(usage'), 'storeWatch.close() 早於 flushWithTimeout(usage)');
});
