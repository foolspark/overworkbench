import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-relay-'));
process.env.CC_HOME = HOME;
process.env.CC_CLAUDE_BIN = path.join(HOME, 'bin', 'claude');
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';

const { cleanText, relayMessage, relayTargets, relayMode, relaySteps, lastReply, lastSender, defaultTarget, deliverSteps } = await import('../web/js/relay-map.js');
const { TermManager } = await import('../core/pty.js');
const { TUI: CLAUDE } = await import('../core/agents/claude/tui.js');
const { TUI: CODEX } = await import('../core/agents/codex/tui.js');
const { TUI: GEMINI } = await import('../core/agents/gemini/tui.js');

const recordingSpawn = (written) => () => ({ onData() {}, onExit() {}, write: (d) => written.push(d), resize() {}, kill() {} });

test('等授權時一律擋下；狀態不明時只填入，不當成閒置', () => {
  for (const tui of [CLAUDE, CODEX, GEMINI]) {
    assert.equal(relayMode({ live: { status: 'waiting' }, tui, draft: false }), 'blocked');
    for (const live of [undefined, null, { status: null }, { status: 'other' }]) assert.equal(relayMode({ live, tui, draft: false }), 'fill');
  }
});

test('能暫存草稿的 agent 閒置或忙碌都直接送；不能的一律填入（本地的 draft:false 不能證明共享的輸入框是空的）', () => {
  for (const status of ['idle', 'busy']) for (const draft of [true, false, undefined]) assert.equal(relayMode({ live: { status }, tui: CLAUDE, draft }), 'send');
  for (const status of ['idle', 'busy']) for (const draft of [true, false, undefined]) assert.equal(relayMode({ live: { status }, tui: CODEX, draft }), 'fill');
});

test('直接送一律先送暫存鍵（不看本地 draft）：上次本文送到、Enter 被拒，重試時殘留的本文會被暫存而不是一起送出', () => {
  const steps = relaySteps('【來自「甲」的訊息】\n內容', CLAUDE);
  assert.equal(steps[0].d, CLAUDE.keys.stash);
  assert.equal(steps.at(-1).d, '\r');
});

test('內容裡的控制字元不能跳出貼上範圍或替使用者按 Enter', () => {
  assert.equal(cleanText('a\x1b[201~\rb\r\n\tc\x03\x9b'), 'a\nb\n\tc');
  assert.equal(relayMessage('甲\n「乙」', ' 內容 '), '【來自「甲 「乙』」的訊息】\n內容');
});

test('目標不含自己、已結束的對話與 Terminal', () => {
  const terms = [{ id: 'me', alive: true }, { id: 'dead', alive: false }, { id: 'sh', alive: true, kind: 'shell' }, { id: 'ok', alive: true }];
  assert.deepEqual(relayTargets(terms, 'me').map((t) => t.id), ['ok']);
});

test('預設內容是最後一則有文字的回覆；預設對象是最近傳訊息來的對話', () => {
  const messages = [
    { role: 'user', text: relayMessage('後端「A」', '請確認') }, { role: 'assistant', text: '確認好了' },
    { role: 'user', text: '謝謝' }, { role: 'assistant', text: ' ' },
  ];
  const targets = [{ id: '1', title: '前端' }, { id: '2', title: '後端「A」' }];
  assert.equal(lastReply(messages), '確認好了');
  assert.equal(defaultTarget(targets, lastSender(messages), (t) => t.title), '2');
  assert.equal(defaultTarget(targets, lastSender([]), (t) => t.title), null);
  assert.equal(defaultTarget(targets.slice(0, 1), null, (t) => t.title), '1');
});

test('任何一步被拒絕就停，不會補送 Enter', async () => {
  const sent = [];
  const refused = await deliverSteps([{ d: 'body', wait: 0 }, { d: '\r', wait: 5 }], async (d) => { sent.push(d); return 'waiting'; }, async () => {});
  assert.equal(refused, 'waiting');
  assert.deepEqual(sent, ['body']);
});

test('TermManager.relay：等授權、Terminal、不存在的終端都不寫入', () => {
  const written = [];
  const tm = new TermManager({ spawnFn: recordingSpawn(written) });
  const agent = tm.start({ cwd: HOME });
  const shell = tm.startShell({ cwd: HOME }, () => ({ bin: 'sh', args: [], env: {} }));
  tm.setLive(agent.id, { status: 'waiting' });
  assert.equal(tm.relay(agent.id, '\r'), 'waiting');
  assert.equal(tm.relay(shell.id, 'ls\r'), 'gone');
  assert.equal(tm.relay('nope', 'x'), 'gone');
  assert.deepEqual(written, []);
  tm.setLive(agent.id, { status: 'busy' });
  assert.equal(tm.relay(agent.id, 'hi'), null);
  assert.deepEqual(written, ['hi']);
  tm.killAll();
});

test('WS relay：沒接著目標的視窗也能傳，並收到結果', async () => {
  const written = [];
  const { start } = await import('../server/index.js');
  const srv = await start({ port: 0, ptySpawn: recordingSpawn(written) });
  const connect = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${new URL(srv.url).port}/ws?token=${srv.token}`);
    const got = [];
    ws.on('message', (raw) => got.push(JSON.parse(raw.toString())));
    await new Promise((resolve) => ws.once('open', resolve));
    const until = async (match) => { for (let i = 0; i < 300; i++) { const m = got.find(match); if (m) return m; await new Promise((r) => setTimeout(r, 10)); } throw new Error('等不到訊息'); };
    return { ws, until, send: (m) => ws.send(JSON.stringify(m)) };
  };
  try {
    const owner = await connect(), other = await connect();
    owner.send({ t: 'start', ref: 1, kind: 'shell', cwd: 'home', cols: 80, rows: 24 });
    const { term: shell } = await owner.until((m) => m.t === 'started' && m.ref === 1);
    owner.send({ t: 'start', ref: 2, agent: 'claude', cwd: HOME, cols: 80, rows: 24 });
    const { term } = await owner.until((m) => m.t === 'started' && m.ref === 2);
    other.send({ t: 'relay', ref: 'a', id: term.id, d: 'hello' });
    assert.equal((await other.until((m) => m.t === 'relayed' && m.ref === 'a')).refused, null);
    other.send({ t: 'relay', ref: 'b', id: shell.id, d: 'ls\r' });
    assert.equal((await other.until((m) => m.t === 'relayed' && m.ref === 'b')).refused, 'gone');
    assert.deepEqual(written, ['hello']);
    owner.ws.close(); other.ws.close();
  } finally {
    await srv.shutdown();
    fs.rmSync(HOME, { recursive: true, force: true });
  }
});
