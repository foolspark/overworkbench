// T-035 S19 測試用假 node-pty 模組（主機以 CC_PTYHOST_PTY_MODULE 載入）。
// 每次 spawn 在 CC_PTYHOST_FAKE_DIR 寫 spawned-<n>.json（bin／args／cwd）；kill 時寫 killed-<n>。
// 寫入 'THROW' 會在下一個 tick 丟出非同步例外（測主機設防）。
import fs from 'node:fs';
import path from 'node:path';

let n = 0;
export function spawn(bin, args, opts) {
  const dir = process.env.CC_PTYHOST_FAKE_DIR;
  const k = ++n;
  if (dir) fs.writeFileSync(path.join(dir, `spawned-${k}.json`), JSON.stringify({ bin, args, cwd: opts && opts.cwd }));
  if (dir) fs.writeFileSync(path.join(dir, `env-${k}.json`), JSON.stringify((opts && opts.env) || {})); // S11：假 PTY 實際收到的 env
  let exitCb = () => {}; let alive = true;
  return {
    pid: 5000 + k,
    onData() {},
    onExit(f) { exitCb = f; },
    write(d) {
      // S11：丟出內容含 env 金鑰的非同步例外，測 log 遮罩
      if (d === 'THROW-SECRET') setTimeout(() => { throw new Error(`boom ${Object.values((opts && opts.env) || {}).find((v) => /^zz-secret/.test(v))}`); }, 0);
      if (d === 'THROW') setTimeout(() => { throw new Error('fake-async-boom'); }, 0); },
    resize() {},
    kill() { if (!alive) return; alive = false; if (dir) fs.writeFileSync(path.join(dir, `killed-${k}`), '1'); exitCb({ exitCode: 0 }); },
  };
}
