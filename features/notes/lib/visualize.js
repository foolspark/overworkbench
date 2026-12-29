// 把 .md 做成自包含單一 html，放同目錄同檔名。
// 背景 claude -p（不注入對話）；md 全文放進提示詞、不開任何工具，html 由 app 寫檔（覆寫前先備份）。
import fsp from 'node:fs/promises';
import path from 'node:path';
import { runBackground } from '../../../v2/core/bgjobs.js';
import { backup } from '../../../v2/core/knowledge.js';

const MAX_MD = 200 * 1024;

export function buildVisualizePrompt(name, md) {
  return `請把下面這份 Markdown 文件「${name}」做成視覺化的 HTML 頁面。

要求：
- 自包含單一檔案：CSS／JS 全部內嵌，不引用任何外部資源（字型、CDN、圖片網址都不要）。
- 內容忠於原文、不增刪事實；用版面、卡片、表格、色塊、圖示等讓結構一眼看懂。
- 繁體中文介面；淺色與深色都好讀（可用 prefers-color-scheme）。

只輸出完整的 HTML 原始碼（從 <!DOCTYPE html> 到 </html>），不要 code fence、不要其他文字。

<文件>
${md}
</文件>`;
}

// 容忍 code fence 與前後說明
export function extractHtml(text) {
  const s = String(text || '');
  const a = s.search(/<!DOCTYPE html|<html[\s>]/i), b = s.toLowerCase().lastIndexOf('</html>');
  return a >= 0 && b > a ? s.slice(a, b + 7) + '\n' : null;
}

export async function visualizeNote(mdPath, { signal, progress = () => {} } = {}) { // 模型＝執行那個 agent 的 toolModel（bgjobs.js 的 modelFor）
  if (path.extname(mdPath).toLowerCase() !== '.md') throw new Error('只能視覺化 .md');
  const md = await fsp.readFile(mdPath, 'utf8');
  if (Buffer.byteLength(md) > MAX_MD) throw new Error('文件太大（上限 200KB）');
  progress('製作 html 中（約 1–3 分鐘）…');
  const { text: raw } = await runBackground('visualize', { prompt: buildVisualizePrompt(path.basename(mdPath), md), signal });
  const html = extractHtml(raw);
  if (!html) throw new Error('AI 回傳的不是完整 HTML');
  const file = mdPath.replace(/\.md$/i, '.html');
  const bak = await backup(file);
  await fsp.writeFile(file, html, 'utf8');
  return { file, replaced: !!bak, backup: bak };
}
