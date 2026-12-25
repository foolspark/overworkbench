#!/usr/bin/env node
// 假的 uloop CLI（測試用，ULOOP_BIN 指向它；指到 .js／.cjs／.mjs 時執行器用目前的 node 執行）。T-030 H13。
// FAKE_ULOOP_SCENARIO=<情境 JSON>：{"<佇列名>":[回應, …]}；同一佇列依序取用，用完後回 {exit:0}。
//   佇列名：一般子指令用子指令名；control-play-mode 用 control-play-mode:<action>（沒帶 --action 當 Play）；
//   execute-dynamic-code 的 --code-file 檔名是 OpenScene.cs 時用 openScene，其他用 execute-dynamic-code。
//   回應欄位：exit（預設 0）、stdout、stderr、sleepMs（先睡再回應，測逾時）、logCount（get-logs 沒給 stdout 時輸出
//   {"Logs":[…]}，長度等於 logCount，預設 0）、pngBytes（預設 1024）、writePng（預設 true）、replaceOutDirWithFile（布林）。
//   execute-dynamic-code 沒給 stdout 時輸出 {"Success":true}。
// FAKE_ULOOP_LOG=<JSONL>：每次被呼叫一開始就先追加一行 {argv, t, q, codeFileContent?}，再睡（被逾時殺掉也有紀錄）；
//   佇列的取用位置也是數這個檔裡同佇列名的行數，所以要用佇列就要設它。
// FAKE_ULOOP_DONE_MARKER=<檔案>：sleepMs 睡完後才寫這個檔（驗證行程樹有沒有被一起殺掉）。
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const sub = argv[0] || '';
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined; };

let q = sub;
if (sub === 'control-play-mode') q = `control-play-mode:${opt('--action') || 'Play'}`;
else if (sub === 'execute-dynamic-code') q = path.basename(opt('--code-file') || '') === 'OpenScene.cs' ? 'openScene' : 'execute-dynamic-code';

const entry = { argv, t: Date.now(), q };
const codeFile = opt('--code-file');
if (codeFile) { try { entry.codeFileContent = fs.readFileSync(codeFile, 'utf8'); } catch { /* 檔不在就不記 */ } }

const LOG = process.env.FAKE_ULOOP_LOG;
let index = 0;
if (LOG) {
  try { index = fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).filter((l) => { try { return JSON.parse(l).q === q; } catch { return false; } }).length; } catch { index = 0; }
  fs.appendFileSync(LOG, JSON.stringify(entry) + '\n');
}

let scenario = {};
if (process.env.FAKE_ULOOP_SCENARIO) { try { scenario = JSON.parse(fs.readFileSync(process.env.FAKE_ULOOP_SCENARIO, 'utf8')); } catch { scenario = {}; } }
const queue = Array.isArray(scenario[q]) ? scenario[q] : [];
const res = queue[index] || { exit: 0 };

function respond() {
  if (sub === 'screenshot') {
    const dir = opt('--output-directory');
    if (dir && res.writePng !== false) {
      if (res.replaceOutDirWithFile) {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.writeFileSync(dir, 'not a directory');
      } else {
        const n = Number.isFinite(res.pngBytes) ? res.pngBytes : 1024;
        const buf = Buffer.alloc(Math.max(n, 0));
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0, 0, Math.min(8, buf.length));
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `Screenshot_${Date.now()}.png`), buf);
      }
    }
  }
  let out = res.stdout;
  if (out === undefined && sub === 'get-logs') {
    const n = Number.isFinite(res.logCount) ? res.logCount : 0;
    out = JSON.stringify({ Logs: Array.from({ length: n }, (_, i) => ({ Type: 'Log', Message: `fake log ${i + 1}` })) });
  }
  if (out === undefined && sub === 'execute-dynamic-code') out = JSON.stringify({ Success: true });
  if (out) process.stdout.write(out);
  if (res.stderr) process.stderr.write(res.stderr);
  process.exitCode = Number.isFinite(res.exit) ? res.exit : 0;
}

if (res.sleepMs > 0) {
  setTimeout(() => {
    if (process.env.FAKE_ULOOP_DONE_MARKER) fs.writeFileSync(process.env.FAKE_ULOOP_DONE_MARKER, 'done');
    respond();
  }, res.sleepMs);
} else respond();
