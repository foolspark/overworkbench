#!/usr/bin/env node
// v2/core/codeql/codeql-cli.js — 自動修正的指令（CC-149 先行版）。在目標 repo 根執行：
//   node codeql-cli.js prepare [--limit 15]     main 模式：關掉已合併 PR 列的誤報、挑一批 main 的 CodeQL 告警＋Deep Scan 發現、切到 fix/codeql-<日期>
//   node codeql-cli.js prepare --pr <N>         PR 模式：挑那張 PR 新增的 CodeQL 告警＋CodeRabbit 未解決審查串、切到 PR 分支
//   node codeql-cli.js pr                       驗判定檔、push；main 模式開新 PR，PR 模式回覆並解決審查串、更新 PR 描述
// 結束碼：0 成功、3 沒有要處理的（prepare）、1 錯誤。工作台 Ctrl+K 的兩個指令開的對話照這兩步跑。
import { prepare, openPr, BATCH_LIMIT } from './codeql.js';

const [cmd, ...rest] = process.argv.slice(2);
const opt = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
let r;
try {
  if (cmd === 'prepare') {
    const n = Number(opt('--limit')), pr = Number(opt('--pr'));
    if (opt('--pr') !== undefined && !(Number.isInteger(pr) && pr > 0)) throw new Error('--pr 要給 PR 編號');
    r = await prepare(process.cwd(), { limit: Number.isInteger(n) && n > 0 ? n : BATCH_LIMIT, ...(pr ? { pr } : {}), ...(opt('--date') ? { date: opt('--date') } : {}) });
  } else if (cmd === 'pr') r = await openPr(process.cwd());
  else r = { code: 1, lines: ['用法：codeql-cli.js prepare [--limit N] [--pr N] | pr'] };
} catch (e) { r = { code: 1, lines: [String(e.message || e)] }; }
(r.code === 1 ? process.stderr : process.stdout).write(r.lines.join('\n') + '\n');
process.exitCode = r.code;
