// v2/core/spec/finish-cli.js — T-029 R8：收尾機械檢查。
// 用法：node finish-cli.js <spec md 路徑>（讀 git 與切片 JSON，不寫檔）
// 檢查：(1) 每條 AC 的紅燈證據早於綠燈（旁檔 time，缺旁檔退回 git 首次加入的 commit 時間；同時間或取不到列「無法判定」）；
//      (2) 帶 `[<編號> …]` 標記的 commit（自 spec 基準 commit 起）改到的檔都在影響地圖內（.meta 先去尾再判）；
//      (3) 完整測試比對基準線（<編號>_evidence/fulltest-compare.json，CC-120）沒有新增失敗，沒有比對結果列「無法判定」。
// 輸出每行 `<AC 編號或檔案路徑>：<原因>`；沒有不符合項印「通過」（結束碼 0），有則結束碼 1；工具失敗結束碼 1、原因在 stderr。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseSpec } from './toolchain/card.js';
import { impactPaths, inScope, normPath, gitPaths } from './toolchain/scope.js';

const list = (x) => (Array.isArray(x) ? x : x == null || x === '' ? [] : [x]);
const str = (x) => (x == null ? '' : String(x));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const git = (cwd, args) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

// 回 { code, bad: string[]（不符合項）, unknown: string[]（無法判定）, err, files（帶標記 commit 改到的檔，不含證據／報告／spec；給 verify-cli）, base }
export function finish(top, specAbs) {
  let text;
  try { text = fs.readFileSync(specAbs, 'utf8'); } catch (e) { return { code: 1, bad: [], unknown: [], err: `讀不到 spec：${e.message}` }; }
  const spec = parseSpec(text);
  const id = (path.basename(specAbs).match(/^([A-Za-z]+-\d+)_/) || [])[1];
  if (!id) return { code: 1, bad: [], unknown: [], err: 'spec 檔名要以「<編號>_」開頭，取不到編號' };
  if (!spec.base) return { code: 1, bad: [], unknown: [], err: 'spec 沒有「基準 commit：`…`」，沒有比對起點' };

  const specs = 'docs/specs';
  const evDir = `${specs}/${id}_evidence`;
  const evRel = (p) => {
    const s = str(p).trim().replace(/\\/g, '/').replace(/^(\.\/)?(docs\/specs\/)?/, '');
    return `${specs}/${s.startsWith(`${id}_evidence/`) ? s : `${id}_evidence/${s}`}`;
  };

  // 切片 JSON：同一條 AC 後面的切片蓋前面的
  const acs = new Map();
  const warnings = [];
  try {
    const dir = path.join(top, evDir, 'slices');
    for (const f of fs.readdirSync(dir).sort()) {
      if (!/\.json$/i.test(f)) continue;
      try {
        const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        for (const a of list(j?.acs)) if (a && str(a.id)) acs.set(str(a.id), a);
      } catch (e) { warnings.push(`警告：切片 JSON ${f} 讀不了，略過（${e.message}）`); }
    }
  } catch { /* 沒有 slices 資料夾：沒有 AC 可查 */ }

  const bad = [], unknown = [];
  const metaTime = (rel) => {
    try { const t = Date.parse(JSON.parse(fs.readFileSync(path.join(top, `${rel}.meta.json`), 'utf8')).time); return Number.isFinite(t) ? t : null; } catch { return null; }
  };
  // guard 證據旁檔：不是 kind:'guard' 回 null（不豁免）；通過＝evidence-cli 寫的最終判定 ok:true
  // （子指令結束碼不等於判定：測試數 0、uloop 認不得都可能結束碼 0；沒有 ok 欄位的舊旁檔一律不通過）
  const guardState = (rel) => {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(top, `${rel}.meta.json`), 'utf8'));
      if (m?.kind !== 'guard') return null;
      return { ok: m.ok === true };
    } catch { return null; }
  };
  const gitTime = (rel) => {
    try {
      const out = git(top, ['--literal-pathspecs', 'log', '--diff-filter=A', '--format=%ct', '--', rel]).split(/\r?\n/).map((s) => Number(s.trim())).filter((x) => Number.isFinite(x) && x > 0);
      return out.length ? Math.min(...out) * 1000 : null;
    } catch { return null; }
  };
  const byNum = (a, b) => a.localeCompare(b, 'en', { numeric: true });
  for (const ac of [...acs.keys()].sort(byNum)) {
    const a = acs.get(ac);
    const red = str(a.red).trim(), green = str(a.green).trim();
    if (!red && !green && !str(a.guard).trim()) continue;
    if (!red) {
      // 守護型豁免（S15）：只免紅燈；guard 旁檔要是 kind:'guard' 且通過，綠燈照舊必須有
      const gd = str(a.guard).trim();
      const g = gd ? guardState(evRel(gd)) : null;
      if (!g) { bad.push(`${ac}：缺紅燈`); continue; }
      if (!g.ok) { bad.push(`${ac}：守護型測試未通過`); continue; }
      if (!green) bad.push(`${ac}：缺綠燈`);
      continue;
    }
    if (!green) { bad.push(`${ac}：缺綠燈`); continue; }
    const rr = evRel(red), gg = evRel(green);
    let tr = metaTime(rr), tg = metaTime(gg);
    if (tr === null || tg === null) { tr = gitTime(rr); tg = gitTime(gg); }
    if (tr === null || tg === null || tr === tg) unknown.push(`${ac}：無法判定`);
    else if (tr > tg) bad.push(`${ac}：紅燈晚於綠燈`);
  }

  // 完整測試比對基準線（CC-120，baseline-cli --compare 寫的）：有新增失敗就不通過；沒比對列無法判定
  let cmp = null;
  try { cmp = JSON.parse(fs.readFileSync(path.join(top, evDir, 'fulltest-compare.json'), 'utf8')); } catch (e) {
    unknown.push(e.code === 'ENOENT' ? '完整測試：沒有比對基準線（baseline-cli --compare）' : `完整測試：比對結果讀不了（${e.message}）`);
  }
  if (cmp) {
    const added = list(cmp.added).map(str);
    if (added.length) bad.push(`完整測試：新增失敗 ${added.length} 條（${added.slice(0, 5).join('、')}${added.length > 5 ? '…' : ''}）`);
  }

  // 範圍：帶標記 commit 改到的檔
  const paths = impactPaths(text);
  const specRel = normPath(path.relative(top, specAbs));
  const mark = new RegExp(`\\[${esc(id)} [^\\]]*\\]`);
  const free = (f) => f.startsWith(`${evDir}/`) || f === `${specs}/${id}_報告.html` || f.toLowerCase() === specRel.toLowerCase();
  let log;
  try { log = git(top, ['log', '--format=%H%x1f%B%x1e', `${spec.base}..HEAD`]); } catch (e) { return { code: 1, bad: [], unknown: [], err: `git log 失敗：${String(e.stderr || e.message).trim()}` }; }
  const seen = new Set();
  for (const rec of log.split('\x1e')) {
    const [h, msg = ''] = rec.replace(/^\s+/, '').split('\x1f');
    if (!h || !mark.test(msg)) continue;
    for (const f of gitPaths(top, ['diff-tree', '--no-commit-id', '--name-only', '-r', '-m', '--root', h.trim()])) {
      if (seen.has(f)) continue;
      seen.add(f);
      if (free(f) || inScope(f, paths) || inScope(f.replace(/\.meta$/, ''), paths)) continue;
      bad.push(`${f}：範圍外`);
    }
  }
  return { code: bad.length ? 1 : 0, bad, unknown, err: warnings.join('\n'), files: [...seen].filter((f) => !free(f)), base: spec.base };
}

function main() {
  const specFile = process.argv[2];
  if (!specFile) { console.error('用法：node finish-cli.js <docs/specs/<編號>_<標題>.md>'); process.exit(1); }
  // spec 與 toplevel 都解開 symlink／短檔名（macOS 的 /var → /private/var、Windows 的 RUNNER~1），同一套寫法才能算相對路徑
  const realOr = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };
  const abs = realOr(path.resolve(specFile));
  let top;
  try { top = normPath(realOr(git(path.dirname(abs), ['rev-parse', '--show-toplevel']).trim())); } catch (e) { console.error(`不是 git repo：${String(e.stderr || e.message).trim()}`); process.exit(1); }
  const r = finish(top, abs);
  for (const l of [...r.bad, ...r.unknown]) console.log(l);
  if (r.code === 0) console.log('通過');
  if (r.err) console.error(r.err);
  process.exit(r.code);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
