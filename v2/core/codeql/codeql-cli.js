#!/usr/bin/env node
// v2/core/codeql/codeql-cli.js — CodeQL 自動修正的指令（CC-149 先行版）。在目標 repo 根執行：
//   node codeql-cli.js prepare [--limit 15]   關掉已合併 PR 列的誤報、挑一批 open 告警、切到 fix/codeql-<日期>；印批次與判定檔路徑
//   node codeql-cli.js pr                     驗判定檔、push 分支、開 PR（描述附修正、誤報與未修正清單）
// 結束碼：0 成功、3 沒有要處理的告警（prepare）、1 錯誤。工作台 Ctrl+K「修正 CodeQL 告警」開的對話照這兩步跑。
import { prepare, openPr, BATCH_LIMIT } from './codeql.js';

const [cmd, ...rest] = process.argv.slice(2);
const opt = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
let r;
try {
  if (cmd === 'prepare') {
    const n = Number(opt('--limit'));
    r = prepare(process.cwd(), { limit: Number.isInteger(n) && n > 0 ? n : BATCH_LIMIT, ...(opt('--date') ? { date: opt('--date') } : {}) });
  } else if (cmd === 'pr') r = openPr(process.cwd());
  else r = { code: 1, lines: ['用法：codeql-cli.js prepare [--limit N] | pr'] };
} catch (e) { r = { code: 1, lines: [String(e.message || e)] }; }
(r.code === 1 ? process.stderr : process.stdout).write(r.lines.join('\n') + '\n');
process.exitCode = r.code;
