#!/usr/bin/env node
// v2/core/codeql/codeql-cli.js — 修正清單的指令（CC-149 先行版）。在目標 repo（或它的 worktree）裡執行：
//   collect              關掉已合併 PR 列的誤報、從各來源抓清單、寫 inbox.json（伺服器在 App 開啟時與按重新整理時呼叫）
//   list                 清單＋狀態＋修正紀錄（JSON）
//   start                stdin 給 JSON 陣列的 key：依目標分支拆組，各開 worktree 與 run（JSON）
//   pr --run <id>        對話裡的 AI 修完後跑：驗判定檔、push、開 PR 或回覆 PR 的審查串
//   release --run <id>   放棄一次修正；clean --run <id> 移除它的 worktree
// --json：結果整個印成 JSON（伺服器用）。結束碼：0 成功、1 錯誤。
import fs from 'node:fs';
import { collect, view, start, openPr, release, clean } from './codeql.js';

const [cmd, ...rest] = process.argv.slice(2);
const opt = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
const asJson = rest.includes('--json');
const id = opt('--run');
const needId = () => { if (!/^[\w-]+$/.test(id || '')) throw new Error('--run 要給修正紀錄的 id'); return id; };
let r;
try {
  const cwd = process.cwd();
  if (cmd === 'collect') r = await collect(cwd);
  else if (cmd === 'list') r = { code: 0, lines: [], ...view(cwd) };
  else if (cmd === 'start') {
    const keys = JSON.parse(fs.readFileSync(0, 'utf8') || '[]');
    if (!Array.isArray(keys)) throw new Error('stdin 要是 key 陣列');
    r = start(cwd, keys.map(String), opt('--date') ? { date: opt('--date') } : {});
  } else if (cmd === 'pr') r = await openPr(cwd, needId());
  else if (cmd === 'release') r = release(cwd, needId());
  else if (cmd === 'clean') r = clean(cwd, needId());
  else r = { code: 1, lines: ['用法：codeql-cli.js collect | list | start | pr --run <id> | release --run <id> | clean --run <id>'] };
} catch (e) { r = { code: 1, lines: [String(e.message || e)] }; }
if (asJson) process.stdout.write(JSON.stringify({ ok: r.code === 0, ...r }) + '\n');
else (r.code === 1 ? process.stderr : process.stdout).write(r.lines.join('\n') + '\n');
process.exitCode = r.code;
