// Windows 的 node-pty 在 spawn() 剛回傳時 pid 是 0，第一次輸出前才有值（docs/AI/livestatus.md「pid 對應」）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-latepid-'));
Object.assign(process.env, { CC_HOME: ROOT, CC_NO_SHELL_PATH: '1', CC_CLAUDE_BIN: path.join(ROOT, 'claude') });
const { TermManager } = await import('../core/pty.js');

function rig() {
  const events = [];
  const p = { pid: 0, onData(fn) { p.data = fn; }, onExit() {}, write() {}, resize() {}, kill() {} };
  const terms = new TermManager({ spawnFn: () => p, onEvent: (t, ev) => events.push(ev.t) });
  return { p, terms, events };
}

for (const [name, open] of [
  ['agent', (terms) => terms.start({ agent: 'claude', cwd: ROOT })],
  ['shell', (terms) => terms.startShell({ cwd: ROOT }, () => ({ bin: 'sh', args: [], env: {} }))],
]) {
  test(`${name} 終端：pid 延後出現 → 輸出時補記並只通知一次`, () => {
    const { p, terms, events } = rig();
    const t = open(terms);
    assert.equal(t.pid, undefined);
    p.pid = 4321;
    p.data('a'); p.data('b');
    assert.equal(t.pid, 4321);
    assert.deepEqual(events, ['pid', 'out', 'out']);
  });
}
