// v2/core/feedback.js — 意見回報：使用者的白話回報 → AI 整理成固定格式 → 預填好的 GitHub「New issue」頁，由使用者自己按送出。
// 收件處＝分享版 repo 的 GitHub Issues（作者端的真相來源，用標題前綴／label 分 bug 與意見）；回報者本機留一份副本在 cc-client/feedback/。
// App 不放任何金鑰、不替使用者送出；送出前的內容（含環境資訊）都看得到、改得了。路徑裡的家目錄與使用者名稱一律遮掉。
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { parseJsonLoose } from './claude.js';
import { runBackground } from './bgjobs.js';
import * as agents from './agents/index.js';
const claudeBinReady = () => agents.get('claude').binReady(); // claude 專屬功能：指令路徑從 claude adapter 拿（async，PATH 還在補就先等，#109）
import { DATA_DIR } from './paths.js';

export const FEEDBACK_REPO = 'foolspark/overworkbench';
export const FEEDBACK_DIR = path.join(DATA_DIR, 'feedback');
export const FB_MAX = 8000;     // 白話回報上限（字元）
const URL_MAX = 7000;           // GitHub 預填網址太長會 414；超過就改成「內容已複製，請貼上」
export const TYPES = { bug: { prefix: '[Bug]', label: 'bug', name: '問題' }, idea: { prefix: '[意見]', label: 'enhancement', name: '意見' } };

// 遮私人資訊：家目錄 → ~，使用者名稱 → <user>（大小寫、正反斜線都認）
export function scrub(text, { home = os.homedir(), user = safeUser() } = {}) {
  let s = String(text || '');
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (home) {
    const parts = home.split(/[\\/]+/).filter(Boolean).map(esc);
    s = s.replace(new RegExp(parts.join('[\\\\/]+'), 'gi'), '~');
  }
  if (user && user.length >= 3) s = s.replace(new RegExp(`(?<![A-Za-z0-9])${esc(user)}(?![A-Za-z0-9])`, 'gi'), '<user>');
  return s;
}
function safeUser() { try { return os.userInfo().username; } catch { return ''; } }

export function buildFeedbackPrompt(text, type) {
  const hint = TYPES[type] ? `使用者自己選的類型：${TYPES[type].name}（${type}）。` : '類型由你判斷：程式壞掉、行為不如預期、錯誤訊息＝bug；想要新功能、改善建議、使用感想＝idea。';
  return `你是軟體問題整理員。下面是使用者對桌面工具「Claude 工作台」（管理 Claude Code 對話的 Electron App）寫的回報，請整理成要貼到 GitHub Issue 的內容，讓開發者一次看懂、少來回追問。

${hint}

規則：
- 繁體中文；技術名詞、錯誤訊息、檔名、指令保留原文，錯誤訊息原樣放進 code block。
- 只整理使用者說過的內容，不要猜原因、不要發明步驟或功能。沒提供的段落寫「（未提供）」。
- 開發者需要、但使用者沒講的資訊，列進「## 可以補充的資訊」（2–4 點，問得具體）。
- title：一句話講清楚是什麼，30 字內，不要加 [Bug] 之類的前綴。

body 格式：
bug →
## 問題摘要
## 重現步驟
1. …
## 預期結果
## 實際結果
## 可以補充的資訊
idea →
## 想要什麼
## 為什麼需要（使用情境）
## 可以補充的資訊

只輸出一個 JSON 物件（不要 code fence、不要其他文字）：
{"type":"bug|idea","title":"…","body":"<Markdown>"}

使用者的回報：
<<<
${text}
>>>`;
}

// 回傳 { type, title, body }（都已遮私人資訊）；opts 轉給 runBackground（signal 可取消）
export async function draftFeedback(text, { type = 'auto', model = 'haiku', ...opts } = {}) {
  const t = String(text || '').trim();
  if (!t) throw new Error('回報內容是空的');
  if (t.length > FB_MAX) throw new Error(`內容太長（${t.length} 字，上限 ${FB_MAX}）`);
  const { text: raw } = await runBackground('feedback', { prompt: buildFeedbackPrompt(scrub(t), type), model, ...opts });
  const j = parseJsonLoose(raw);
  if (!j || typeof j.body !== 'string' || !j.body.trim()) throw new Error('AI 回傳的格式不正確');
  return {
    type: TYPES[type] ? type : (TYPES[j.type] ? j.type : 'bug'),
    title: scrub(String(j.title || '').replace(/^\s*\[[^\]]*\]\s*/, '').trim()).slice(0, 80),
    body: scrub(j.body.trim()),
  };
}

// 環境資訊：App 版本／commit、Windows、Node、Electron、claude 版本、啟用的插件
let claudeVer = null;
async function claudeVersion() {
  if (claudeVer) return claudeVer;
  const bin = await claudeBinReady();
  return new Promise((resolve) => execFile(bin, ['--version'], { windowsHide: true, timeout: 10000 },
    (e, out) => resolve(e ? '（無法取得）' : (claudeVer = String(out).trim().split(/\r?\n/)[0]))));
}
function gitCommit(appRoot) {
  return new Promise((resolve) => execFile('git', ['log', '-1', '--format=%h %cs'], { cwd: appRoot, windowsHide: true, timeout: 10000 },
    (e, out) => resolve(e ? '' : String(out).trim())));
}
// claudeOn：claude 有沒有啟用（R13）——沒啟用就不跑 claude --version，這一列寫「未啟用」。必填：漏傳不猜
export async function collectEnv({ appRoot, plugins = [], claudeOn }) {
  if (typeof claudeOn !== 'boolean') throw new Error('collectEnv：claudeOn 必填');
  let version = '?'; try { version = JSON.parse(await fsp.readFile(path.join(appRoot, 'package.json'), 'utf8')).version; } catch { /* */ }
  const [commit, claude] = await Promise.all([gitCommit(appRoot), claudeOn ? claudeVersion() : '（未啟用）']);
  return [
    ['App', `v2 · ${version}${commit ? ` · ${commit}` : ''}`],
    ['系統', `${os.type()} ${os.release()} (${os.arch()})`],
    ['Node', process.version],
    process.versions.electron && ['Electron', process.versions.electron],
    ['claude', claude],
    ['啟用的插件', plugins.join('、') || '（無）'],
  ].filter(Boolean);
}
// 附進回報的日誌（CC-65）：最後 LOG_LINES 行，從後往前取到 LOG_CHARS 字為止
export const LOG_LINES = 200, LOG_CHARS = 4000;
export function logTail(lines) {
  const out = []; let n = 0;
  for (const l of lines.slice(-LOG_LINES).reverse()) { if (n + l.length + 1 > LOG_CHARS) break; out.unshift(l.replaceAll('```', "'''")); n += l.length + 1; }
  return out.join('\n');
}
export const envText = (env) => env.map(([k, v]) => `- ${k}：${v}`).join('\n');

// 組成最後的 issue：title 帶類型前綴；body＝整理結果＋（可選）環境資訊＋（可選）最近的日誌＋摺起來的原文
export function composeIssue({ type, title, body, original = '', env = null, logs = null }) {
  const T = TYPES[type] || TYPES.bug;
  const t = String(title || '').trim() || (String(original).trim().split(/\r?\n/)[0] || '').slice(0, 30) || '（未命名）';
  const main = String(body || '').trim() || String(original).trim();
  const parts = [scrub(main)];
  if (env) parts.push(`<details><summary>環境資訊</summary>\n\n${scrub(envText(env))}\n</details>`);
  if (Array.isArray(logs) && logs.length) parts.push(`<details><summary>最近的日誌</summary>\n\n\`\`\`\n${scrub(logTail(logs))}\n\`\`\`\n</details>`);
  if (original.trim() && original.trim() !== main) parts.push(`<details><summary>回報原文</summary>\n\n${scrub(original.trim())}\n</details>`);
  parts.push('<sub>由 Overworkbench「意見回報」產生</sub>');
  return { type: TYPES[type] ? type : 'bug', title: `${T.prefix} ${scrub(t)}`, body: parts.join('\n\n'), label: T.label };
}

// 預填網址：labels 只有對 repo 有 triage 權限的人會生效，所以分類主要靠標題前綴
export function issueUrl({ title, body, label }, repo = FEEDBACK_REPO) {
  const q = (b) => `https://github.com/${repo}/issues/new?` + new URLSearchParams({ title, body: b, labels: label }).toString();
  const url = q(body);
  if (url.length <= URL_MAX) return { url, truncated: false };
  return { url: q('（內容太長放不進網址，已複製到剪貼簿：請在這裡按 Ctrl+V 貼上；macOS 按 Cmd+V）'), truncated: true };
}

// 本機副本：送出前寫一份，網頁沒送成功也找得回來
export async function saveLocal(issue, { dir = FEEDBACK_DIR, now = new Date() } = {}) {
  await fsp.mkdir(dir, { recursive: true });
  const p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}-${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}`;
  const file = path.join(dir, `${stamp}-${issue.type}.md`);
  await fsp.writeFile(file, `# ${issue.title}\n\n${issue.body}\n`, 'utf8');
  return file;
}
