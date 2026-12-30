// v2/core/spec/flow/recall.js — 回流（T-019 R2、R3）：同專案最近幾份回顧文件的「流程優化建議」，給掃描（影響分析）與追問的提示詞。
// 只讀檔，不呼叫 AI；漏問紀錄由 store.recentEscapes 讀。沒有紀錄就回空字串／空陣列，提示詞和改動前逐字相同。
import fs from 'node:fs';
import path from 'node:path';

const cut = (s, max) => (s.length > max ? `${s.slice(0, max)}…（已截斷）` : s);

// docs/specs/*_回顧.md 照修改時間由新到舊取 max 份，各取「## 流程優化建議」段；合計超過 maxChars 截斷
export function retroAdvice(project, { max = 3, maxChars = 3000 } = {}) {
  const dir = path.join(project, 'docs', 'specs');
  let files = [];
  try { files = fs.readdirSync(dir).filter((n) => n.endsWith('_回顧.md')).map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs })); } catch { return ''; }
  const parts = [];
  for (const { n } of files.sort((a, b) => b.t - a.t)) {
    if (parts.length >= max) break;
    let text = '';
    try { text = fs.readFileSync(path.join(dir, n), 'utf8'); } catch { continue; }
    const sec = (text.split(/\r?\n## 流程優化建議\s*\r?\n/)[1] || '').split(/\r?\n## /)[0].trim();
    if (sec) parts.push(`【${n}】\n${sec}`);
  }
  return parts.length ? cut(parts.join('\n\n'), maxChars) : '';
}

// 提示詞用的回流資料：{ advice, escapes, overrides }（escapes＝同專案最新的漏問；overrides＝最新沒照建議的作答（CC-117）；都是新的在前）
export const recallOf = (store, project) => ({ advice: retroAdvice(project), escapes: store.recentEscapes?.(project, 10) || [], overrides: store.recentOverrides?.(project, 10) || [] });
