#!/usr/bin/env node
// 假的 gh CLI（測試用，GH_BIN 指向它）。FAKE_GH=<tag>｜unauth｜404｜broken；其餘值當 tag_name 回 releases/latest。
// FAKE_GH_ARGS_LOG=<檔案>：把收到的參數附加寫入。
import fs from 'node:fs';

const mode = process.env.FAKE_GH || '';
if (process.env.FAKE_GH_ARGS_LOG) fs.appendFileSync(process.env.FAKE_GH_ARGS_LOG, JSON.stringify(process.argv.slice(2)) + '\n');
const fail = (msg) => { process.stderr.write(msg + '\n'); process.exit(1); };
if (mode === 'unauth') fail('To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.');
if (mode === '404') fail('gh: Not Found (HTTP 404)');
if (mode === 'broken') fail('gh: something exploded');
process.stdout.write(JSON.stringify({ tag_name: mode, html_url: `https://github.com/foolspark/overworkbench/releases/tag/${mode}`, body: '## 新功能\n\n- 一\n- 二\n' }));
