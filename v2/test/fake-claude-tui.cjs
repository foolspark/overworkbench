#!/usr/bin/env node
// 假的互動式 claude（Electron 自檢用：CC_CLAUDE_BIN=v2/test/fake-claude-tui.cjs）：啟動時印一次自己的 pid 與參數，之後把輸入原樣回顯、一直活著。
// 用來驗「分頁拖出成新視窗後 claude 沒有被重啟」：新視窗重播的輸出裡只會有同一個 pid（#67）。
// FAKE_CLAUDE_LOG=<檔案>：把 PTY 收到的位元組原樣（raw mode，不經行規範）逐塊記成 JSON lines {"d":…}（#77 比對送進 PTY 的位元組）
// FAKE_CLAUDE_SESSIONS=<資料夾>（#145）：像真的 claude 那樣寫 <資料夾>/<自己的 pid>.json（即時狀態，docs/AI/livestatus.md），
//   欄位 pid／sessionId（--session-id、-r 或 --resume 的值，沒有就亂數）／cwd／startedAt／kind／status／name／nameSource／updatedAt。
//   一開始 idle；送出一行（Enter）→ busy，FAKE_CLAUDE_BUSY_MS（預設 1500）後回 idle；整行 /wait → waiting（下一行送出才變）；
//   name 啟動就有：「<cwd 資料夾名>-<流水號>」、nameSource derived；整行 /rename <名稱> → name＝該名稱、nameSource user（status 不變）；
//   整行 /clear → 換新的 sessionId、重新自動命名、idle（pid 不變）；整行 /exit → 結束行程；結束（SIGHUP／SIGTERM／exit）時刪檔。自檢時指向 <CC_HOME>/sessions。
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const log = process.stdin.isTTY ? process.env.FAKE_CLAUDE_LOG : null; // 只記 PTY（背景的 claude -p 走 pipe，不記）
if (log) process.stdin.setRawMode(true);
process.stdout.write(`FAKE-CLAUDE pid=${process.pid} args=${process.argv.slice(2).join(' ')}\r\n`);
const live = process.env.FAKE_CLAUDE_SESSIONS ? sessionsFile(process.env.FAKE_CLAUDE_SESSIONS) : null;
process.stdin.on('data', (d) => {
  if (log) fs.appendFileSync(log, JSON.stringify({ d: d.toString('utf8') }) + '\n');
  process.stdout.write(d);
  if (live) live.input(d.toString('utf8'));
});
setInterval(() => {}, 1 << 30);
// FAKE_CLAUDE_SPIN=1：像 claude 思考中那樣每 300ms 吐一次轉圈字元（#68 的「進行中」判定）
if (process.env.FAKE_CLAUDE_SPIN) { let i = 0; setInterval(() => process.stdout.write('\r' + '|/-\\'[i++ % 4] + ' 思考中'), 300); }
process.on('SIGHUP', () => process.exit(0));
if (live) process.on('SIGTERM', () => process.exit(0)); // 結束時要跑 exit 刪檔

function sessionsFile(dir) {
  const file = path.join(dir, `${process.pid}.json`);
  const argv = process.argv.slice(2);
  const argOf = (...names) => { for (const n of names) { const i = argv.indexOf(n); if (i >= 0 && argv[i + 1]) return argv[i + 1]; } return null; };
  const busyMs = Number(process.env.FAKE_CLAUDE_BUSY_MS) || 1500;
  let seq = 0;
  const autoName = () => ({ name: `${path.basename(process.cwd())}-${++seq}`, nameSource: 'derived' });
  const s = { pid: process.pid, sessionId: argOf('--session-id', '-r', '--resume') || randomUUID(), cwd: process.cwd(),
    startedAt: Date.now(), kind: 'interactive', status: 'idle', ...autoName(), updatedAt: Date.now() };
  let line = '', timer = null;
  const write = () => { // 整檔改寫（先寫暫存檔再 rename）：讀的一方不會看到寫到一半的內容
    s.updatedAt = Date.now();
    try { fs.mkdirSync(dir, { recursive: true }); const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(s)); fs.renameSync(tmp, file); } catch { /* */ }
  };
  const set = (status) => { clearTimeout(timer); timer = null; s.status = status; write(); };
  process.on('exit', () => { try { fs.unlinkSync(file); } catch { /* */ } });
  write();
  return {
    // 逐字追行（raw mode 收到 \r、行規範下收到 \n）；escape 序列（方向鍵、bracketed paste 標記、焦點回報）不算字
    input(d) {
      for (const ch of d.replace(/\x1b\[[0-9;?]*[A-Za-z~]/g, '')) {
        if (ch !== '\r' && ch !== '\n') { if (ch === '\x7f' || ch === '\b') line = line.slice(0, -1); else if (ch >= ' ') line += ch; continue; }
        const cmd = line.trim(); line = '';
        if (!cmd) continue;
        if (cmd === '/exit') process.exit(0);
        else if (cmd === '/wait') set('waiting');
        else if (cmd === '/clear') { s.sessionId = randomUUID(); Object.assign(s, autoName()); set('idle'); }
        else if (cmd.startsWith('/rename ')) { Object.assign(s, { name: cmd.slice(8).trim(), nameSource: 'user' }); write(); }
        else {
          set('busy');
          timer = setTimeout(() => set('idle'), busyMs);
        }
      }
    },
  };
}
