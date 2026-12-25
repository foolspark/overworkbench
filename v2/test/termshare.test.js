// 多個前端共用一個終端時的尺寸規則（#49）：純邏輯＋兩個 WS client 接同一個終端的伺服器測試（拋棄式 CC_HOME、假 PTY）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createShare, join, leave, settle, claim, mayResize, viewFor, isUserInput } from '../core/termshare.js';
import { termPlan, keepRowVisible } from '../web/js/termshare-map.js';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-share-'));
process.env.CC_HOME = HOME;
// 假 PTY 用不到 claude 的路徑：給固定值（不存在，不會碰到使用者的 claude）、不補 PATH，免得第一次 start 跑同步的
// login shell（ensureShellPath）找 claude，負載下會擋住伺服器好幾秒、讓「等 started」逾時（#93）。也不排更新檢查（每次啟動都會 git fetch 真的 repo）
process.env.CC_CLAUDE_BIN = path.join(HOME, 'bin', 'claude');
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
const SID = '49494949-4949-4949-8949-494949494949';
const GRACE = 150;

// ── 純邏輯 ──
test('owner 判定：第一個接上的是 owner，後來接上的不是；操作才換人', () => {
  const s = createShare();
  assert.equal(join(s, 1, 'a'), true);
  assert.deepEqual(viewFor(s, 1), { owner: true, shared: false });
  assert.equal(join(s, 2, 'b'), false, '後來接上的不搶 owner');
  assert.deepEqual(viewFor(s, 1), { owner: true, shared: true });
  assert.deepEqual(viewFor(s, 2), { owner: false, shared: true });
  assert.equal(mayResize(s, 2), false);
  assert.equal(claim(s, 2), true);
  assert.equal(mayResize(s, 2), true);
  assert.equal(mayResize(s, 1), false);
  assert.equal(claim(s, 2), false, '已經是 owner：沒有變化');
  assert.equal(claim(s, 99), false, '沒接上的不能接手');
});

test('owner 離開：寬限期內不換人，寬限期過了只剩一個就由它接手', () => {
  const s = createShare();
  join(s, 1, 'a'); join(s, 2, 'b');
  assert.deepEqual(leave(s, 1), { changed: true, grace: true });
  assert.equal(mayResize(s, 2), false, '寬限期內剩下的前端還不是 owner');
  assert.equal(settle(s), true);
  assert.deepEqual(viewFor(s, 2), { owner: true, shared: false });
});

test('owner 離開後還有兩個以上：寬限期過了也沒有 owner，等下一個操作的人', () => {
  const s = createShare();
  join(s, 1, 'a'); join(s, 2, 'b'); join(s, 3, 'c');
  leave(s, 1);
  assert.equal(settle(s), false);
  assert.equal(s.owner, null);
  assert.equal(claim(s, 3), true);
  assert.equal(mayResize(s, 3), true);
  // 沒有 owner 時走掉一個、只剩一個 → 它接手
  const z = createShare();
  join(z, 1, 'a'); join(z, 2, 'b'); join(z, 3, 'c');
  leave(z, 1); settle(z); leave(z, 2);
  assert.equal(mayResize(z, 3), true);
});

test('owner 那一頁重連（Ctrl+R、斷線）：不論新舊連線誰先到，owner 都還是它', () => {
  // 舊連線先關：寬限期內同一頁接回來
  const s = createShare();
  join(s, 1, 'desk'); join(s, 2, 'phone');
  leave(s, 1);
  assert.equal(join(s, 3, 'desk'), true);
  assert.equal(mayResize(s, 3), true);
  assert.equal(settle(s), false, '寬限期結束時 owner 已經回來');
  assert.equal(mayResize(s, 2), false);
  // 新連線先到：接上當下不搶（複製出來的分頁也是同一個 view），舊連線一關就交給它、不必等寬限期
  const z = createShare();
  join(z, 1, 'desk'); join(z, 2, 'phone');
  assert.equal(join(z, 3, 'desk'), false);
  assert.equal(mayResize(z, 1), true);
  assert.deepEqual(leave(z, 1), { changed: true, grace: false });
  assert.equal(mayResize(z, 3), true);
  assert.equal(mayResize(z, 2), false);
  // 不是 owner 的那一頁重連：不會因此變成 owner
  const y = createShare();
  join(y, 1, 'desk'); join(y, 2, 'phone');
  leave(y, 2);
  assert.equal(join(y, 3, 'phone'), false);
  assert.equal(mayResize(y, 1), true);
  // 沒帶 view 的不互相認
  const x = createShare();
  join(x, 1, ''); join(x, 2, '');
  assert.equal(mayResize(x, 1), true);
  leave(x, 1);
  assert.equal(join(x, 3, ''), false);
});

test('單一前端：接上就是 owner；重新整理後仍是 owner', () => {
  const s = createShare();
  join(s, 1, 'a');
  assert.deepEqual(leave(s, 1), { changed: true, grace: false });
  assert.equal(join(s, 2, 'a'), true);
  assert.deepEqual(viewFor(s, 2), { owner: true, shared: false });
});

test('isUserInput：打字、控制鍵、方向鍵、貼上算操作；xterm 自動回覆與滑鼠回報不算', () => {
  for (const d of ['a', '中文', '\r', '\x03', '\x13', '\x1b', '\x1b[A', '\x1bOA', '\x1b\r', '\x1b[200~貼上\x1b[201~', '\x1b[Ia']) assert.equal(isUserInput(d), true, JSON.stringify(d));
  for (const d of ['', '\x1b[I', '\x1b[O', '\x1b[I\x1b[O', '\x1b[12;34R', '\x1b[0n', '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[?2026;2$y', '\x1b[8;24;80t',
    // xterm 6 實際回的（Electron 自檢裡讓假 claude 送查詢錄到的）
    '\x1b[?1;2c\x1b[>0;276;0c\x1b[39;3R\x1b[0n', '\x1b[?2026;2$y\x1b[?1004;1$y\x1b]10;rgb:d8d8/dede/e9e9\x1b\\\x1b]11;rgb:2e2e/3434/4040\x1b\\\x1b[?39;3R\x1bP1$r0m\x1b\\\x1b]4;1;rgb:cccc/0000/0000\x1b\\',
    '\x1b[<0;10;5M', '\x1b[<35;10;5m', '\x1b[M !!', '\x1b]11;rgb:1212/1313/1a1a\x1b\\', '\x1b]10;rgb:ffff/ffff/ffff\x07', '\x1bP1$r0m\x1b\\']) assert.equal(isUserInput(d), false, JSON.stringify(d));
});

test('termPlan：owner 或還沒收到狀態 → 照自己的版面；不是 owner → 用 PTY 的欄列數', () => {
  assert.deepEqual(termPlan(null), { mode: 'fit' });
  assert.deepEqual(termPlan({ cols: 120, rows: 40, owner: true, shared: true }), { mode: 'fit' });
  assert.deepEqual(termPlan({ cols: 120, rows: 40, owner: false, shared: true }), { mode: 'follow', cols: 120, rows: 40, banner: true });
  assert.deepEqual(termPlan({ cols: 120, rows: 40, owner: false, shared: false }), { mode: 'follow', cols: 120, rows: 40, banner: false }, 'owner 剛離開的寬限期：先照原尺寸，不顯示提示條');
  assert.deepEqual(termPlan({ cols: 0, rows: 40, owner: false, shared: true }), { mode: 'fit' }, '尺寸不合理就不跟');
});

test('keepRowVisible：游標列留在可視範圍內', () => {
  assert.equal(keepRowVisible({ cursorTop: 100, cellH: 20, viewH: 400, scrollTop: 0 }), 0);
  assert.equal(keepRowVisible({ cursorTop: 600, cellH: 20, viewH: 400, scrollTop: 0 }), 240);
  assert.equal(keepRowVisible({ cursorTop: 100, cellH: 20, viewH: 400, scrollTop: 240 }), 100);
  assert.equal(keepRowVisible({ cursorTop: 100, cellH: 0, viewH: 400, scrollTop: 7 }), 7);
});

// ── 伺服器：兩個 WS client 接同一個終端 ──
let srv, port;
const ptys = [];
const fakePty = (bin, args, opts) => {
  let out = () => {};
  const p = { cols: opts.cols, rows: opts.rows, sizes: [], wrote: [], onData(cb) { out = cb; }, onExit() {}, write(d) { p.wrote.push(d); out('echo:' + d); }, resize(c, r) { p.cols = c; p.rows = r; p.sizes.push(c + 'x' + r); }, kill() {} };
  ptys.push(p); return p;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 等到條件成立（有上限）：斷言「已經發生」的地方用它，不用固定 sleep——完整 npm test 平行跑、機器忙時 100ms 內可能還沒到（CC-45）
const until = async (fn, ms = 2000) => { for (const end = Date.now() + ms; !fn() && Date.now() < end;) await sleep(20); };
const opened = new Set(); // 所有開過的 WS：某一題中途失敗沒走到 close() 時，after 統一切掉，測試檔行程才結束得了（#93）
function client(view) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  opened.add(ws);
  const got = []; const waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); got.push(m); for (const w of [...waiters]) if (w.fn(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } });
  const c = {
    ws, got,
    send: (m) => ws.send(JSON.stringify(m)),
    // 等下一則符合的訊息（只看呼叫之後才到的）
    next: (fn, ms = 2000) => new Promise((resolve, reject) => { const w = { fn, resolve }; waiters.push(w); setTimeout(() => reject(new Error('等不到訊息；已收到：' + JSON.stringify(got.slice(-6)))), ms).unref(); }),
    last: (t, id) => got.filter((m) => m.t === t && (!id || m.id === id)).pop(),
    close: () => new Promise((r) => { ws.once('close', r); ws.close(); }),
  };
  c.ready = new Promise((resolve) => ws.once('open', () => { if (view) c.send({ t: 'hi', view }); resolve(c); }));
  return c;
}
const tsize = (id) => (m) => m.t === 'tsize' && m.id === id;

before(async () => {
  const proj = path.join(HOME, 'work', 'p');
  fs.mkdirSync(proj, { recursive: true });
  const dir = path.join(HOME, 'projects', proj.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SID + '.jsonl'), JSON.stringify({ type: 'user', sessionId: SID, cwd: proj, timestamp: '2026-11-14T00:00:00Z', message: { role: 'user', content: '測試' } }) + '\n');
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: fakePty, ownerGrace: GRACE });
  port = new URL(srv.url).port;
});
after(async () => { for (const ws of opened) { try { ws.terminate(); } catch { /* */ } } await srv?.shutdown(); try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ } });

test('兩個 client 接同一個終端：尺寸以 owner 為準，輸入或 claim 才換人，owner 斷線後剩下的接手', async () => {
  const A = await client('view-a').ready;
  A.send({ t: 'start', ref: 1, sessionId: SID, cols: 120, rows: 40 });
  const st = await A.next((m) => m.t === 'started');
  const id = st.term.id; const pty = ptys[ptys.length - 1];
  assert.deepEqual(st.size, { cols: 120, rows: 40, owner: true, shared: false }, '第一個 start 的 client 是 owner');

  // A（owner）送 size：PTY 改變，A 收到通知
  let p = A.next(tsize(id));
  A.send({ t: 'size', id, cols: 118, rows: 38 });
  assert.deepEqual(await p, { t: 'tsize', id, cols: 118, rows: 38, owner: true, shared: false });
  assert.deepEqual(pty.sizes, ['118x38']);

  // B 接回同一個終端（start 同一個 session）：不是 owner，started／replay 都帶 A 的尺寸；A 被告知現在有別的前端
  const B = await client('view-b').ready;
  p = A.next(tsize(id));
  B.send({ t: 'start', ref: 7, sessionId: SID, cols: 47, rows: 42 });
  const bst = await B.next((m) => m.t === 'started');
  assert.equal(bst.term.id, id, '接回同一個終端，不起第二個 claude');
  assert.deepEqual(bst.size, { cols: 118, rows: 38, owner: false, shared: true });
  const rp = B.last('replay', id) || await B.next((m) => m.t === 'replay');
  assert.deepEqual(rp.size, { cols: 118, rows: 38, owner: false, shared: true });
  assert.deepEqual(await p, { t: 'tsize', id, cols: 118, rows: 38, owner: true, shared: true });
  assert.deepEqual(pty.sizes, ['118x38'], '接上不會改 PTY 尺寸');

  // B（非 owner）送 size：PTY 不變、沒有人收到通知
  const nA = A.got.length, nB = B.got.length;
  B.send({ t: 'size', id, cols: 47, rows: 42 });
  await sleep(120);
  assert.deepEqual(pty.sizes, ['118x38'], '非 owner 的 size 被丟掉');
  assert.equal(A.got.slice(nA).filter(tsize(id)).length + B.got.slice(nB).filter(tsize(id)).length, 0);

  // A 再送 size：B 收到帶 A 尺寸與 owner 資訊的通知
  p = B.next(tsize(id));
  A.send({ t: 'size', id, cols: 100, rows: 30 });
  assert.deepEqual(await p, { t: 'tsize', id, cols: 100, rows: 30, owner: false, shared: true });

  // xterm 的自動回覆（焦點、游標位置）不算操作：B 送了也不會變成 owner，但位元組照樣進 PTY
  B.send({ t: 'in', id, d: '\x1b[I' }); B.send({ t: 'in', id, d: '\x1b[3;1R' });
  await until(() => pty.wrote[pty.wrote.length - 1] === '\x1b[3;1R');
  assert.deepEqual(pty.wrote.slice(-2), ['\x1b[I', '\x1b[3;1R']);
  B.send({ t: 'size', id, cols: 47, rows: 42 });
  await sleep(80);
  assert.deepEqual(pty.sizes, ['118x38', '100x30']);

  // B 送輸入 → 成為 owner；A 收到通知變成非 owner；之後 B 的 size 生效
  const pa = A.next(tsize(id)); const pb = B.next(tsize(id));
  B.send({ t: 'in', id, d: 'x' });
  assert.deepEqual(await pb, { t: 'tsize', id, cols: 100, rows: 30, owner: true, shared: true });
  assert.deepEqual(await pa, { t: 'tsize', id, cols: 100, rows: 30, owner: false, shared: true });
  assert.equal(pty.wrote[pty.wrote.length - 1], 'x');
  p = A.next(tsize(id));
  B.send({ t: 'size', id, cols: 47, rows: 42 });
  assert.deepEqual(await p, { t: 'tsize', id, cols: 47, rows: 42, owner: false, shared: true });
  assert.deepEqual(pty.sizes, ['118x38', '100x30', '47x42']);
  A.send({ t: 'size', id, cols: 120, rows: 40 });
  await sleep(100);
  assert.equal(pty.sizes.length, 3, 'A 已不是 owner：size 不生效');

  // A 明確接手（點終端、按「改用這個裝置的寬度」）
  const pa2 = A.next(tsize(id)); const pb2 = B.next(tsize(id));
  A.send({ t: 'claim', id });
  assert.equal((await pa2).owner, true);
  assert.equal((await pb2).owner, false);
  A.send({ t: 'size', id, cols: 120, rows: 40 });
  await B.next((m) => tsize(id)(m) && m.cols === 120);

  // owner（A）斷線：寬限期內 B 還不是 owner，過了之後只剩它 → 自動成為 owner，它的 size 生效
  p = B.next((m) => tsize(id)(m) && m.owner);
  const t0 = Date.now();
  await A.close();
  const m = await p;
  assert.ok(Date.now() - t0 >= GRACE - 20, '寬限期過了才接手');
  assert.deepEqual(m, { t: 'tsize', id, cols: 120, rows: 40, owner: true, shared: false });
  B.send({ t: 'size', id, cols: 47, rows: 42 });
  await until(() => pty.sizes[pty.sizes.length - 1] === '47x42');
  assert.equal(pty.sizes[pty.sizes.length - 1], '47x42');

  // 重連的那一頁（attach）：不是 owner，replay 帶目前尺寸
  const A2 = await client('view-a').ready;
  A2.send({ t: 'attach', id });
  const rp2 = await A2.next((x) => x.t === 'replay');
  assert.deepEqual(rp2.size, { cols: 47, rows: 42, owner: false, shared: true });
  await A2.close(); await B.close();
});

test('owner 那一頁重新整理：寬限期內接回來仍是 owner，另一個前端不會被升成 owner', async () => {
  const A = await client('desk').ready;
  A.send({ t: 'start', ref: 1, cwd: path.join(HOME, 'work', 'p'), cols: 120, rows: 40 });
  const id = (await A.next((m) => m.t === 'started')).term.id; const pty = ptys[ptys.length - 1];
  const B = await client('phone').ready;
  B.send({ t: 'attach', id });
  await B.next((m) => m.t === 'replay');
  await A.close();
  const A2 = await client('desk').ready;
  A2.send({ t: 'attach', id });
  const rp = await A2.next((m) => m.t === 'replay');
  assert.deepEqual(rp.size, { cols: 120, rows: 40, owner: true, shared: true });
  await sleep(GRACE + 80);
  assert.equal(B.got.filter((m) => tsize(id)(m) && m.owner).length, 0, 'B 從頭到尾沒被升成 owner');
  B.send({ t: 'size', id, cols: 47, rows: 42 });
  await sleep(80);
  assert.deepEqual(pty.sizes, [], 'PTY 尺寸沒被動過');
  // detach 也算離開：A2 detach 後過了寬限期，B 接手
  const p = B.next((m) => tsize(id)(m) && m.owner);
  A2.send({ t: 'detach', id });
  await p;
  A2.send({ t: 'kill', id });
  await sleep(50);
  await A2.close(); await B.close();
});
