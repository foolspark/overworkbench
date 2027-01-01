// 資訊欄的「PID」分類（Terminal 分頁）：選哪一段、何時顯示是純邏輯（web/js/shellpid-map.js），在這裡測；
// termInfo 只有 shell 帶 pid 在 shell.test.js。實際畫面與點擊複製靠 Electron 自檢。
import * as WS from './web-src.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { idSectionOf, shellPidView, PID_COPIED } from '../web/js/shellpid-map.js';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const read = (f) => fs.readFileSync(path.join(web, f), 'utf8');
const shell = (o = {}) => ({ kind: 'shell', agent: null, sessionId: null, alive: true, pid: 4242, ...o });

test('idSectionOf：Terminal 分頁一律 PID，不受「資訊欄顯示 SESSION」控制；agent 分頁是 SESSION，設定關掉就不畫', () => {
  for (const sessionInfo of [true, false, undefined]) assert.equal(idSectionOf(shell(), { sessionInfo }), 'pid', `sessionInfo=${sessionInfo}`);
  assert.equal(idSectionOf(shell({ alive: false }), { sessionInfo: true }), 'pid', '沒在跑也還是 PID 那一段（由 shellPidView 決定畫不畫），不會退回 SESSION');
  const agent = { agent: 'claude', sessionId: 'abc', alive: true };
  assert.equal(idSectionOf(agent, { sessionInfo: true }), 'session');
  assert.equal(idSectionOf(agent, {}), 'session', '預設開');
  assert.equal(idSectionOf(agent, { sessionInfo: false }), null);
  assert.equal(idSectionOf(null, {}), null);
});

test('shellPidView：活著的 Terminal 有正整數 pid 才顯示；文字就是 pid', () => {
  const v = shellPidView(shell());
  assert.deepEqual(Object.keys(v).sort(), ['pid', 'title']);
  assert.equal(v.pid, '4242');
  assert.match(v.title, /PID：4242/); assert.match(v.title, /點一下複製/);
});

test('shellPidView：沒在跑、沒有 pid、pid 不合法、不是 Terminal 都整段不畫', () => {
  assert.equal(shellPidView(shell({ alive: false })), null, '結束後不畫');
  for (const pid of [undefined, null, 0, -1, 1.5, '4242', NaN]) assert.equal(shellPidView(shell({ pid })), null, `pid=${String(pid)}`);
  assert.equal(shellPidView({ agent: 'claude', alive: true, pid: 4242 }), null, 'agent 分頁不顯示 PID');
  assert.equal(shellPidView(null), null); assert.equal(shellPidView(undefined), null);
});

test('toast 文字固定', () => assert.equal(PID_COPIED, '已複製 PID'));

test('inspector 接線：PID 分類標題、點一下複製（先走 clipboard API）、與 SESSION 同一個位置、用 .kv.link（手機 44px）', () => {
  const src = read('js/ui/inspector.js');
  assert.match(src, /const which = idSectionOf\(t, S\.settings\);/);
  assert.match(src, /which === 'pid' \? pidSection\(t\)/);
  const fn = src.slice(src.indexOf('function pidSection('), src.indexOf('\n}\n', src.indexOf('function pidSection(')));
  assert.match(fn, /shellPidView\(t\)/);
  assert.match(fn, /h\('h3', 'PID'\)/);
  assert.match(fn, /navigator\.clipboard\.writeText\(pid\)/);
  assert.match(fn, /toast\(PID_COPIED\)/);
  assert.match(fn, /div\.kv\.sid\.link/);
  assert.doesNotMatch(src, /Terminal（不是 agent 對話/, 'Terminal 分頁不再顯示 SESSION 的那行說明');
  const css = WS.css();
  assert.match(css.slice(css.lastIndexOf('@media')), /\.insp \.kv\.link \{ min-height: 44px; display: flex; align-items: center; \}/);
});
