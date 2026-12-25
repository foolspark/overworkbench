#!/usr/bin/env node
// UserPromptSubmit hook：prompt 命中 ~/.claude/tech-kb/INDEX.md 的關鍵字時注入相關筆記提示（最多 3 篇）；沒命中就不輸出。
// INDEX 由工作台維護，格式：- [標題](檔名) ｜ 關鍵字1, 關鍵字2 ｜ 摘要（改格式要同步下方 regex）。錯誤一律放行（fail-open）。
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const KB = path.join(process.env.CC_HOME || path.join(process.env.HOME || process.env.USERPROFILE || os.homedir(), '.claude'), 'tech-kb'); // CC_HOME：測試用
const MAX = 3;

try {
  let input = {};
  try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { /* */ }
  const prompt = String(input.prompt || '');
  if (prompt.trim().length < 6 || /^\s*\//.test(prompt)) process.exit(0); // slash 指令不提示
  const index = fs.readFileSync(path.join(KB, 'INDEX.md'), 'utf8');
  const items = [];
  for (const line of index.split(/\r?\n/)) {
    const m = line.match(/^- \[(.+?)\]\(<?(.+?)>?\) ｜ (.*?) ｜ ?(.*)$/);
    if (!m) continue;
    items.push({ title: m[1], file: m[2], kws: m[3].split(',').map((s) => s.trim()).filter((s) => s.length >= 2) });
  }
  if (!items.length) process.exit(0);
  // 太常見的關鍵字沒有鑑別力
  const df = new Map();
  for (const it of items) for (const k of new Set(it.kws.map((x) => x.toLowerCase()))) df.set(k, (df.get(k) || 0) + 1);
  const common = Math.max(3, items.length * 0.2);
  const p = prompt.toLowerCase();
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 英數關鍵字要整詞比對（避免 "go" 命中 "google"）；中日韓關鍵字直接包含即可
  const hit = (k) => (/^[\x00-\x7f]+$/.test(k) ? new RegExp(`(^|[^a-z0-9])${esc(k)}($|[^a-z0-9])`).test(p) : p.includes(k));
  const scored = [];
  for (const it of items) {
    const ks = [...new Set(it.kws.map((x) => x.toLowerCase()))].filter((k) => df.get(k) <= common && hit(k));
    if (ks.length) scored.push({ it, n: ks.length, ks });
  }
  if (!scored.length) process.exit(0);
  scored.sort((a, b) => b.n - a.n);
  const top = scored.slice(0, MAX);
  const lines = top.map(({ it, ks }) => `- ${it.title}（命中：${ks.join(', ')}）→ ${path.join(KB, it.file)}`);
  process.stdout.write(`[tech-kb] 可能相關的技術筆記（需要時再用 tech-kb skill 讀全文，不相關就忽略）：\n${lines.join('\n')}\n`);
} catch { /* fail-open */ }
process.exit(0);
