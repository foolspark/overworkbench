// v2/core/spec/flow/prefix.js — 專案編號前綴（CC-49）：存在目標專案的 docs/specs/.ticket-prefix（一行文字），隨 repo 走、hook 也讀得到。
// 格式沿用 ISSUES.md 編號的前綴部分（v2/core/issues.js 的 ID_RE）：英文字母開頭、最多 12 個英數字；一律存成大寫。
// 沒有檔、空檔或格式不合都當成「沒設定」（建議編號照舊 T-）。issues-hint.cjs 有同一套讀法，改一處要兩處同步。
import fs from 'node:fs';
import path from 'node:path';

export const PREFIX_RE = /^[A-Za-z][A-Za-z0-9]{0,11}$/;
export const PREFIX_FILE = path.join('docs', 'specs', '.ticket-prefix');

export function readPrefix(dir) {
  let t;
  try { t = fs.readFileSync(path.join(dir, PREFIX_FILE), 'utf8').trim(); } catch { return null; }
  return PREFIX_RE.test(t) ? t.toUpperCase() : null;
}

// prefix＝'' 是清空：寫成空檔，不刪檔（不刪使用者資料）。格式不合丟 400
export function writePrefix(dir, prefix) {
  const p = String(prefix ?? '').trim();
  if (p && !PREFIX_RE.test(p)) throw Object.assign(new Error('前綴要英文字母開頭、最多 12 個英數字（例如 WB）'), { status: 400 });
  const file = path.join(dir, PREFIX_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, p ? p.toUpperCase() + '\n' : '');
  fs.renameSync(tmp, file);
  return p ? p.toUpperCase() : null;
}
