// T-031 S1 / AC15.1：歸檔 API（POST /api/conversations/:id/archive）的 409→force 順序特性測試（基準 B1）。
// 盤點的批次歸檔只從前端逐筆打這支 API，這裡鎖住：分頁開著不帶 force 回 409 {live:true}、分頁與對話都不動；帶 force 才關分頁、廣播 term-closed、對話變 archived。
// 拋棄式 CC_HOME／HOME；claude 是假 PTY，不碰真的 claude。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-archroute-'));
const UH = path.join(ROOT, 'home');
const PROJ = path.join(ROOT, 'work', 'proj');
for (const d of [UH, PROJ]) fs.mkdirSync(d, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude'); // 不存在：不會碰到使用者的 claude

const P = await import('../core/paths.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const id = randomUUID();
const dir = path.join(P.PROJECTS_DIR, P.folderOf(PROJ));
fs.mkdirSync(dir, { recursive: true });
const FILE = path.join(dir, `${id}.jsonl`);
fs.writeFileSync(FILE, JSON.stringify({ type: 'user', sessionId: id, cwd: PROJ, timestamp: new Date().toISOString(), message: { role: 'user', content: '盤點要歸檔的對話' } }) + '\n');

let srv, base, H, port;
const ptys = [];
const fakePty = () => { const p = { killed: false, onData() {}, onExit() {}, write() {}, resize() {}, kill() { p.killed = true; } }; ptys.push(p); return p; };
const call = (method, p, body) => fetch(base + p, { method, headers: H, ...(body ? { body: JSON.stringify(body) } : {}) });
const find = async () => (await (await call('GET', '/api/conversations?fresh=1')).json()).list.find((c) => c.id === id);

before(async () => {
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: () => fakePty() });
  port = new URL(srv.url).port; base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { await srv?.shutdown({ waitPty: true }); try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

test('AC15.1 歸檔 API 分頁開著先 409、帶 force 後關分頁再歸檔', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  const got = [];
  ws.on('message', (raw) => got.push(JSON.parse(raw.toString())));
  await new Promise((r) => ws.once('open', r));
  try {
    ws.send(JSON.stringify({ t: 'start', ref: 'a', cols: 100, rows: 30, sessionId: id }));
    const end = Date.now() + 8000;
    let started = null;
    while (!started && Date.now() < end) { started = got.find((m) => m.t === 'started' && m.ref === 'a'); await sleep(30); }
    assert.ok(started, '開了 claude 分頁（假終端）'); assert.equal(started.term.sessionId, id);
    assert.equal((await find()).state, 'recent');

    // 不帶 force：409 {live:true}，分頁仍在、對話仍 recent、檔案沒動
    const r1 = await call('POST', `/api/conversations/${id}/archive`, {});
    assert.equal(r1.status, 409);
    const b1 = await r1.json();
    assert.equal(b1.live, true); assert.equal(b1.ok, false);
    assert.ok((await (await call('GET', '/api/conversations')).json()).terms.some((t) => t.sessionId === id && t.alive), '分頁仍在');
    assert.equal(ptys.some((p) => p.killed), false);
    assert.equal(got.some((m) => m.t === 'term-closed'), false);
    assert.equal((await find()).state, 'recent'); assert.ok(fs.existsSync(FILE));

    // 帶 force：關分頁、廣播 term-closed、對話變 archived
    const r2 = await call('POST', `/api/conversations/${id}/archive`, { force: true });
    const b2 = await r2.json();
    assert.equal(r2.status, 200); assert.equal(b2.ok, true, JSON.stringify(b2));
    assert.ok(ptys.some((p) => p.killed), '分頁被關');
    assert.ok(got.some((m) => m.t === 'term-closed' && m.id === started.term.id), '廣播 term-closed');
    assert.equal((await find()).state, 'archived'); assert.equal(fs.existsSync(FILE), false);
    assert.equal((await (await call('GET', '/api/conversations')).json()).terms.some((t) => t.sessionId === id && t.alive), false);
  } finally { ws.close(); }
});
