// v2/core/spec/ask-cli.js — 在 ISSUES.md 加待確認題、改 issue 狀態（T-029 R6）。
// 用法：node ask-cli.js <編號> add --text "AC2.1 …" [--sub "- 前置：…"]…   成功只印題號（含冪等回傳既有題號）
//      node ask-cli.js <編號> status <符號>                              符號：" "、~、?、x、-
// --text／--sub 後面的下一個 token 一律當值（以 - 開頭也照收）。失敗結束碼 1、原因在 stderr。
// 題文可含「｜」；子行沒帶列點自動補「- 」；GAP 題號格式不對或已用過時報錯並給下一個可用編號（CC-132）。
// ISSUES.md 先找 git repo 根，沒有就用目前工作目錄。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { addAsk, askOf, parseIssues, setStatus, STATUS_OF, ISSUES_FILE } from '../issues.js';

const fail = (msg) => { console.error(msg); process.exit(1); };
const USAGE = '用法：node ask-cli.js <編號> add --text "AC2.1 …" [--sub "…"]…｜node ask-cli.js <編號> status <符號>';

function issuesDir() {
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
    if (top && fs.existsSync(path.join(top, ISSUES_FILE))) return top;
  } catch { /* 不是 git repo */ }
  return process.cwd();
}

// 回錯誤訊息（帶這張票下一個可用的 GAP 題號），沒問題回空字串；找不到票交給 addAsk 報
function gapCheck(dir, id, text) {
  let src = '';
  try { src = fs.readFileSync(path.join(dir, ISSUES_FILE), 'utf8'); } catch { return ''; }
  const it = parseIssues(src).find((x) => x.id === String(id).toUpperCase());
  if (!it) return '';
  const used = new Set(it.asks.flatMap((q) => [...q.text.matchAll(/GAP-(\d+)/g)].map((m) => Number(m[1]))));
  const next = `GAP-${Math.max(0, ...used) + 1}`;
  const m = text.match(/^GAP-(\d+)\b/);
  if (!m) return `缺口題號要寫成 GAP-<數字>，${it.id} 下一個可用的是 ${next}：${text.slice(0, 30)}`;
  if (!used.has(Number(m[1]))) return '';
  const q = askOf(text), key = (a) => JSON.stringify([a.text.split('\n')[0].trim(), a.def]); // 〔驗證〕票會補選項，不比 options
  if (it.asks.some((a) => key(a) === key(q))) return ''; // 同一題重送：addAsk 冪等回既有題號
  return `${m[0]} 在 ${it.id} 已經用過，下一個可用的是 ${next}`;
}

const [id, cmd, ...rest] = process.argv.slice(2);
if (!id || !cmd) fail(USAGE);
const dir = issuesDir();
try {
  if (cmd === 'add') {
    let text = null; const sub = [];
    for (let i = 0; i < rest.length; i++) {
      if ((rest[i] === '--text' || rest[i] === '--sub') && i + 1 < rest.length) { const v = rest[++i]; if (rest[i - 1] === '--text') text = v; else sub.push(v); }
      else fail(`參數錯誤：${rest[i]}\n${USAGE}`);
    }
    if (text === null) fail(`缺 --text\n${USAGE}`);
    text = text.trim();
    // 缺口題號：GAP-S5-1、GAP3 之類報告與 Stop hook 認不得，會被當成 AC 實測題；重號也擋（CC-132）
    const gap = /^GAP/i.test(text) ? gapCheck(dir, id, text) : '';
    if (gap) fail(gap);
    if (!/^(AC\d+\.\d+|GAP-\d+)\b/.test(text) || /^(AC\d+\.\d+|GAP-\d+)\s*[|｜]/.test(text)) fail('題文要以 ACx.y 或 GAP-n 開頭（一題只寫一個，不要寫成「AC1.2|GAP-1」），沒有寫入');
    // 子行沒帶列點就補「- 」：parseIssues 只認「- 前置：」這類帶列點的子行
    process.stdout.write(`${await addAsk(dir, id, { text, sub: sub.map((s) => (/^\s*[-*+]\s/.test(s) ? s : `- ${s.trim()}`)) })}\n`);
  } else if (cmd === 'status') {
    if (rest.length !== 1 || !(rest[0] in STATUS_OF)) fail(`符號不對：${rest[0] ?? ''}（可用：空白、~、?、x、-）`);
    await setStatus(dir, id, STATUS_OF[rest[0]]);
  } else fail(`不認得的子指令：${cmd}\n${USAGE}`);
} catch (e) { fail(e.message); }
