// v2/core/spec/pr-cli.js — CC-141：收尾時產 PR 標題與描述草稿（main 只收 squash PR，PR 標題就是 main 上那筆的訊息）。
// 用法：node pr-cli.js <spec md 路徑>；寫 docs/specs/<編號>_PR.md（和 spec 同資料夾），標準輸出印檔案路徑。push 與開 PR 由人執行。
// 標題：帶 `[<編號> …]` 標記的 commit（自 spec 基準 commit 起）最多的類型（有 feat 就是 feat）與範圍，加 spec 標題與編號。
// 內文：做了什麼（標記 commit 的標題，舊到新）、驗收（切片 JSON 的 AC 判定）、測試（完整測試比對）；證據被 .gitignore 忽略時註明只留本機。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseSpec } from './toolchain/card.js';
import { normPath } from './toolchain/scope.js';

const list = (x) => (Array.isArray(x) ? x : x == null || x === '' ? [] : [x]);
const str = (x) => (x == null ? '' : String(x));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const git = (cwd, args) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
const TITLE_RE = /^([a-z]+)(?:\(([^)]+)\))?!?: (.+)$/;
const VERDICT = { pass: '✅ 符合', fail: '❌ 不符合', wait: '⏳ 待人實測', na: '⏭ 不適用' }; // 切片 JSON 的判定值（report.js 的 VERDICTS）
const cell = (s) => str(s).replace(/\{[a-z]+:([^}]*)\}/g, '$1').replace(/\|/g, '｜').replace(/\s*\n\s*/g, ' ').trim();
const most = (xs) => { const n = new Map(); for (const x of xs) n.set(x, (n.get(x) || 0) + 1); return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] || ''; };

// 回 { code, file?, title?, body?, err }
export function prDraft(top, specAbs) {
  let text;
  try { text = fs.readFileSync(specAbs, 'utf8'); } catch (e) { return { code: 1, err: `讀不到 spec：${e.message}` }; }
  const spec = parseSpec(text);
  const id = (path.basename(specAbs).match(/^([A-Za-z]+-\d+)_/) || [])[1];
  if (!id) return { code: 1, err: 'spec 檔名要以「<編號>_」開頭，取不到編號' };
  if (!spec.base) return { code: 1, err: 'spec 沒有「基準 commit：`…`」，沒有比對起點' };
  const mark = new RegExp(`\\[${esc(id)} [^\\]]*\\]`);
  let log;
  try { log = git(top, ['log', '--reverse', '--format=%s%x1f%B%x1e', `${spec.base}..HEAD`]); } catch (e) { return { code: 1, err: `git log 失敗：${String(e.stderr || e.message).trim()}` }; }
  const subjects = [];
  for (const rec of log.split('\x1e')) {
    const [s, msg = ''] = rec.replace(/^\s+/, '').split('\x1f');
    if (s && mark.test(msg)) subjects.push(s.trim());
  }
  if (!subjects.length) return { code: 1, err: `基準 commit ${spec.base} 之後沒有帶 [${id} …] 標記的 commit` };
  const parsed = subjects.map((s) => TITLE_RE.exec(s)).filter(Boolean);
  const types = parsed.map((m) => m[1]);
  const type = types.includes('feat') ? 'feat' : most(types) || 'feat';
  const scope = most(parsed.filter((m) => m[2]).map((m) => m[2]));
  const name = spec.title.replace(new RegExp(`^SPEC\\s+${esc(id)}\\s+\\S+?：`), '').trim() || id;
  const title = `${type}${scope ? `(${scope})` : ''}: ${name}（${id}）`;

  const evDir = path.join(path.dirname(specAbs), `${id}_evidence`);
  const acs = new Map();
  try {
    for (const f of fs.readdirSync(path.join(evDir, 'slices')).filter((x) => /^S\w*\.json$/i.test(x)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
      try { for (const a of list(JSON.parse(fs.readFileSync(path.join(evDir, 'slices', f), 'utf8')).acs)) if (a?.id) acs.set(a.id, a); } catch { /* 壞掉的切片 JSON 略過 */ }
    }
  } catch { /* 沒有 slices 資料夾 */ }
  let cmp = null;
  try { cmp = JSON.parse(fs.readFileSync(path.join(evDir, 'fulltest-compare.json'), 'utf8')); } catch { /* 沒有比對 */ }
  let ignored = false;
  try { execFileSync('git', ['check-ignore', '-q', '--', normPath(path.relative(top, specAbs))], { cwd: top, stdio: 'ignore' }); ignored = true; } catch { /* 有追蹤 */ }

  const L = [`<!-- 由 spec 的 pr-cli 從 ${id} 產生；第一行是 PR 標題（squash 後就是 main 上那筆的訊息），其餘是描述。送出前看過再改。 -->`, title, '', '## 做了什麼', ...subjects.map((s) => `- ${s}`)];
  L.push('', '## 驗收');
  if (!acs.size) L.push('- （沒有切片 JSON，驗收結果見開發報告）');
  else {
    const n = (v) => [...acs.values()].filter((a) => a.verdict === v).length;
    L.push(`共 ${acs.size} 條：符合 ${n('pass')}、不符合 ${n('fail')}、其他 ${acs.size - n('pass') - n('fail')}。`, '', '| AC | 結果 | 驗什麼 |', '|---|---|---|');
    for (const a of acs.values()) L.push(`| ${a.id} | ${VERDICT[a.verdict] || cell(a.verdict) || '—'} | ${cell(a.plain).slice(0, 160) || '—'} |`);
  }
  L.push('', '## 測試');
  if (cmp) L.push(`- 完整測試比對基準線：新增失敗 ${list(cmp.added).length}、既有失敗 ${list(cmp.existing).length}、已修好 ${list(cmp.fixed).length}`);
  else L.push('- 完整測試比對基準線：沒有比對結果');
  if (ignored) L.push(`- 證據、切片 JSON 和報告只留在開發者本機（docs/specs 不進 repo），需要時請開發者提供。`);
  L.push('', `標籤：${type === 'fix' ? 'bug' : type === 'docs' ? 'documentation' : 'enhancement'}`);
  const body = `${L.join('\n')}\n`;
  const file = path.join(path.dirname(specAbs), `${id}_PR.md`);
  try { fs.writeFileSync(file, body); } catch (e) { return { code: 1, err: `寫不了 ${file}：${e.message}` }; }
  return { code: 0, file, title, body, err: '' };
}

function main() {
  const specFile = process.argv[2];
  if (!specFile) { console.error('用法：node pr-cli.js <docs/specs/<編號>_<標題>.md>'); process.exit(1); }
  const realOr = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };
  const abs = realOr(path.resolve(specFile));
  let top;
  try { top = normPath(realOr(git(path.dirname(abs), ['rev-parse', '--show-toplevel']).trim())); } catch (e) { console.error(`不是 git repo：${String(e.stderr || e.message).trim()}`); process.exit(1); }
  const r = prDraft(top, abs);
  if (r.code === 0) console.log(normPath(path.relative(top, r.file)));
  if (r.err) console.error(r.err);
  process.exit(r.code);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
