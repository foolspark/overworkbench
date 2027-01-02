// v2/core/spec/report/usage.js — 全自動開發一輪的用量統計，寫進 <編號>_報告.html 的固定區塊（CC-93）。
// 一輪＝第一句是 autoDevPrompt「請照 … 全自動開發 <id>：」的那個對話（devmark.parse 認），子代理＝該對話的 subagents，不用時間推定。
// 算法同 ~/.claude/cc-client/autodev-stats/stats.mjs（長期統計，兩邊數字要一致）：usage 以 message.id 去重；
// 牆鐘＝第一筆到最後一筆紀錄；實際耗時＝相鄰紀錄間隔加總，單一間隔超過 IDLE_CAP 只算 IDLE_CAP（排除等人、卡住的 shell）。
// 報告產生時就算好寫進 html：日後對話被刪或歸檔也不影響。CLI 是 usage-cli.js（收尾子代理在 commit 前跑）。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from '../devmark.js';

export const IDLE_CAP = 10 * 60000;
export const MARK_START = '<!-- cc-usage:start -->';
export const MARK_END = '<!-- cc-usage:end -->';
const HEAD_BYTES = 256 * 1024; // 認對話只讀檔頭：第一句在最前面

const parseLines = (txt) => txt.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const readRecs = (f) => parseLines(fs.readFileSync(f, 'utf8'));
const ts = (r) => (r.timestamp ? Date.parse(r.timestamp) : NaN);

export function measure(recs) {
  const seen = new Map();
  const u = { calls: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  const times = [];
  for (const r of recs) {
    const t = ts(r); if (!Number.isNaN(t)) times.push(t);
    if (r.type !== 'assistant' || !r.message?.usage) continue;
    const id = r.message.id || r.uuid;
    // 串流分段同一個 id 會寫好幾筆，前面幾筆的 output 還沒算完：各欄取最大值（CC-75）
    const x = r.message.usage, v = [x.input_tokens || 0, x.cache_creation_input_tokens || 0, x.cache_read_input_tokens || 0, x.output_tokens || 0];
    const p = seen.get(id);
    if (!p) { seen.set(id, v); continue; }
    for (let i = 0; i < 4; i++) p[i] = Math.max(p[i], v[i]);
  }
  for (const [i, cw, cr, o] of seen.values()) { u.calls++; u.input += i; u.cacheWrite += cw; u.cacheRead += cr; u.output += o; }
  times.sort((a, b) => a - b);
  let active = 0;
  for (let i = 1; i < times.length; i++) active += Math.min(times[i] - times[i - 1], IDLE_CAP);
  return { ...u, total: u.input + u.cacheWrite + u.cacheRead + u.output, start: times[0] ?? NaN, end: times.at(-1) ?? NaN, wallMs: times.length ? times.at(-1) - times[0] : 0, activeMs: active };
}

function headRecs(f) {
  let fd;
  try {
    fd = fs.openSync(f, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = fs.readSync(fd, buf, 0, HEAD_BYTES, 0);
    return parseLines(buf.subarray(0, n).toString('utf8'));
  } catch { return []; } finally { if (fd !== undefined) fs.closeSync(fd); }
}
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b?.type === 'text').map((b) => b.text).join('') : '');
const firstPrompt = (recs) => textOf(recs.find((r) => r.type === 'user' && !r.isSidechain && r.message)?.message?.content);
const lastTs = (f) => readRecs(f).reduce((m, r) => { const t = ts(r); return Number.isNaN(t) ? m : Math.max(m, t); }, -Infinity);
const dirsIn = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };
const jsonlsIn = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.jsonl')).map((e) => e.name); } catch { return []; } };

// 解開 symlink 再比（macOS 的 /var → /private/var：git 與 process.cwd() 回真實路徑，對話 cwd 不一定）；路徑不存在就解開最近的上層
function real(p) {
  let d = p, rest = '';
  for (;;) {
    try { return path.join(fs.realpathSync.native(d), rest); } catch { /* 往上找存在的那層 */ }
    const up = path.dirname(d);
    if (up === d) return p;
    rest = path.join(path.basename(d), rest); d = up;
  }
}
// 比對路徑用的鍵：解開 symlink 與 Windows 8.3 短檔名（RUNNER~1 → 長名，git 回的是長名）後 Windows 再轉小寫；findSpecRun 也用它
export const pathKey = (p) => { const r = real(path.resolve(String(p || ''))); return process.platform === 'win32' ? r.toLowerCase() : r; };
const norm = pathKey;
// 報告所在 git 專案的主工作目錄（報告在 worktree 裡時，對話 cwd 是主專案）；不是 git 專案回 null
export function mainRootOf(file) {
  let d = path.dirname(path.resolve(file));
  while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
  const r = spawnSync('git', ['-C', d, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', windowsHide: true });
  const common = r.status === 0 ? r.stdout.trim() : '';
  return common && path.basename(common) === '.git' ? norm(path.dirname(common)) : null;
}

// 找編號 id 的全自動開發對話：projects/<專案>/<session>.jsonl（子代理在 <session>/subagents）與歸檔區 <session>.jsonl（<session>.files/subagents）。
// 全自動開發一定派子代理，只看有 subagents 資料夾的對話。編號是各專案各自編的，對話的 cwd 要是報告所在的專案
// （報告在 cwd 底下，或 cwd 是報告所在 worktree 的主專案）。同專案同編號有好幾輪（例如中斷後重開）取最後有紀錄的那一輪。
export function findRun(id, { projectsDir, archiveDir, report }) {
  const rep = norm(report), main = mainRootOf(report);
  const inProject = (cwd) => !!cwd && (rep.startsWith(norm(cwd) + path.sep) || norm(cwd) === main);
  const cands = [];
  for (const p of dirsIn(projectsDir)) {
    const pdir = path.join(projectsDir, p);
    for (const s of dirsIn(pdir)) cands.push({ file: path.join(pdir, s + '.jsonl'), subDir: path.join(pdir, s, 'subagents') });
  }
  for (const n of dirsIn(archiveDir)) if (n.endsWith('.files')) cands.push({ file: path.join(archiveDir, n.slice(0, -'.files'.length) + '.jsonl'), subDir: path.join(archiveDir, n, 'subagents') });
  const hits = cands.filter((c) => fs.existsSync(c.subDir) && fs.existsSync(c.file)).filter((c) => {
    const recs = headRecs(c.file), m = parse(firstPrompt(recs));
    return m?.mode === 'auto' && m.id === id && inProject(recs.find((r) => r.cwd)?.cwd);
  });
  if (!hits.length) return null;
  return hits.map((c) => ({ ...c, last: lastTs(c.file) })).sort((a, b) => b.last - a.last)[0];
}

// 同專案同編號的「所有輪」（T-039 AC3.2，多輪彙總用）：以 session（jsonl 主檔名）去重，主檔區優先於歸檔區，依開場時間由舊到新。
// project＝對話 cwd（主專案目錄）；startedAt 取開場 user 行（第一句是「全自動開發 <id>：」）的 timestamp，讀不到改用檔案 mtime。
// findRun／collectRun 不動，報告口徑維持最後一輪。
export function findRuns(project, id, { projectsDir, archiveDir } = {}) {
  const want = norm(project);
  // 候選從主對話 jsonl 枚舉（不要求子代理資料夾存在：舊輪子代理資料缺了仍要算主對話，由 buildDevCost 標不完整）
  const cands = [];
  for (const p of dirsIn(projectsDir)) {
    const pdir = path.join(projectsDir, p);
    for (const f of jsonlsIn(pdir)) { const s = f.slice(0, -'.jsonl'.length); cands.push({ sessionId: s, mainFile: path.join(pdir, f), subagentDir: path.join(pdir, s, 'subagents') }); }
  }
  for (const f of jsonlsIn(archiveDir)) {
    const s = f.slice(0, -'.jsonl'.length);
    cands.push({ sessionId: s, mainFile: path.join(archiveDir, f), subagentDir: path.join(archiveDir, `${s}.files`, 'subagents') });
  }
  const seen = new Set(), out = [];
  for (const c of cands) { // 主檔區在前：同 sessionId 先到先得
    if (seen.has(c.sessionId)) continue;
    const recs = headRecs(c.mainFile);
    const open = recs.find((r) => r.type === 'user' && !r.isSidechain && r.message);
    const m = parse(textOf(open?.message?.content));
    const cwd = recs.find((r) => r.cwd)?.cwd;
    if (m?.mode !== 'auto' || m.id !== id || !cwd || norm(cwd) !== want) continue;
    seen.add(c.sessionId);
    const t = open.timestamp ? Date.parse(open.timestamp) : NaN;
    out.push({ ...c, startedAt: Number.isNaN(t) ? fs.statSync(c.mainFile).mtime.toISOString() : new Date(t).toISOString(), startedAtSource: Number.isNaN(t) ? 'mtime' : 'message' });
  }
  return out.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}

/** 對話的工作目錄（第一筆帶 cwd 的紀錄）：CC-99 回填時拿來找同專案的 spec 執行紀錄 */
export const cwdOf = (file) => headRecs(file).find((r) => r.cwd)?.cwd || null;

const SHORT = /(opus|sonnet|haiku|fable)/i;
// 子代理的模型：派工時寫的（meta.model）優先；沒寫（沿用主對話）就用紀錄裡出現最多的實際模型
export function modelOf(meta, recs) {
  if (meta?.model) return meta.model;
  const n = {};
  for (const r of recs) if (r.type === 'assistant' && r.message?.model && r.message.model !== '<synthetic>') n[r.message.model] = (n[r.message.model] || 0) + 1;
  const top = Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0];
  return top ? (top.match(SHORT)?.[1].toLowerCase() || top) : '(沿用)';
}

export function collectRun({ file, subDir }) {
  const main = measure(readRecs(file).filter((r) => !r.isSidechain));
  const agents = [];
  for (const f of fs.readdirSync(subDir).filter((n) => n.endsWith('.meta.json'))) {
    let meta; try { meta = JSON.parse(fs.readFileSync(path.join(subDir, f), 'utf8')); } catch { continue; }
    const jf = path.join(subDir, f.replace('.meta.json', '.jsonl'));
    if (!fs.existsSync(jf)) continue;
    const recs = readRecs(jf);
    agents.push({ name: meta.description || '(未命名)', model: modelOf(meta, recs), ...measure(recs) });
  }
  agents.sort((a, b) => (a.start || 0) - (b.start || 0));
  const all = [main, ...agents];
  const sum = (k) => all.reduce((a, x) => a + x[k], 0);
  const starts = all.map((x) => x.start).filter(Number.isFinite), ends = all.map((x) => x.end).filter(Number.isFinite);
  const total = { calls: sum('calls'), input: sum('input'), cacheWrite: sum('cacheWrite'), cacheRead: sum('cacheRead'), output: sum('output'), total: sum('total'), activeMs: sum('activeMs'), wallMs: starts.length ? Math.max(...ends) - Math.min(...starts) : 0 };
  const subTotal = agents.reduce((a, x) => a + x.total, 0);
  const opus = agents.filter((x) => /opus/i.test(x.model)).reduce((a, x) => a + x.total, 0);
  return { main, agents, total, subTotal, opusPct: subTotal ? Math.round((opus / subTotal) * 100) : null };
}

// 子代理 description → 歸屬（T-039 AC3.3）：'S<n>'（可有單號前綴、S4a／S4b 歸 S4）、'finish'（收尾／驗收開頭）、'main'、'unassigned'
export function sliceKey(description, isMain = false) {
  if (isMain) return 'main';
  const d = typeof description === 'string' ? description : '';
  const m = d.match(/^(?:[A-Z]+-\d+\s+)?S(\d+)[a-z]?\b/);
  if (m) return `S${m[1]}`;
  if (/^(?:收尾|驗收)/.test(d.replace(/^[A-Z]+-\d+\s+/, ''))) return 'finish';
  return 'unassigned';
}

const COLS = ['calls', 'input', 'cacheWrite', 'cacheRead', 'output'];
const zero = () => ({ calls: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, total: 0 });
const addInto = (a, x) => { for (const k of COLS) a[k] += x[k] || 0; a.total = a.input + a.cacheWrite + a.cacheRead + a.output; return a; };
const byNum = (a, b) => Number(a.slice(1)) - Number(b.slice(1));

// items: [{ name, isMain?, calls, input, cacheWrite, cacheRead, output }] → { slices:{S1:{…}}, main, finish, unassigned }
export function groupBySlice(items) {
  const out = { slices: {}, main: zero(), finish: zero(), unassigned: zero() };
  for (const it of items) {
    const k = sliceKey(it.name, !!it.isMain);
    addInto(k[0] === 'S' ? (out.slices[k] ||= zero()) : out[k], it);
  }
  return out;
}

// 多輪彙總成 run.devCost（T-039 AC3.4）。rounds 是 findRuns 的回傳；純函式，只讀檔不寫檔。
// 缺子代理 jsonl、jsonl 讀不了、meta 讀不懂、沒有 subagents 資料夾 → complete=false，其餘照算；jsonl 最後一行寫到一半由 parseLines 略過。
export function buildDevCost(rounds, now) {
  const items = [];
  let complete = true;
  for (const r of rounds) {
    try { items.push({ isMain: true, ...measure(readRecs(r.mainFile).filter((x) => !x.isSidechain)) }); } catch { complete = false; }
    let names;
    try { names = fs.readdirSync(r.subagentDir); } catch { complete = false; continue; }
    const metas = names.filter((n) => n.endsWith('.meta.json'));
    // 子代理 jsonl 逐檔讀：讀不了（權限、被鎖…）就標不完整、略過該檔，其他照算
    const recsOf = (f) => { try { return readRecs(path.join(r.subagentDir, f)); } catch { complete = false; return null; } };
    for (const n of names.filter((x) => x.endsWith('.jsonl'))) if (!metas.includes(n.replace(/\.jsonl$/, '.meta.json'))) {
      complete = false;
      const recs = recsOf(n);
      if (recs) items.push({ name: '', ...measure(recs) });
    }
    for (const f of metas) {
      let meta;
      try { meta = JSON.parse(fs.readFileSync(path.join(r.subagentDir, f), 'utf8')); } catch { complete = false; continue; }
      const jn = f.replace(/\.meta\.json$/, '.jsonl');
      if (!fs.existsSync(path.join(r.subagentDir, jn))) { complete = false; continue; }
      const recs = recsOf(jn);
      if (recs) items.push({ name: meta?.description, ...measure(recs) });
    }
  }
  const g = groupBySlice(items);
  return {
    at: now, rounds: rounds.length, sessions: rounds.map((r) => r.sessionId), agent: 'claude', complete,
    slices: Object.keys(g.slices).sort(byNum).map((id) => ({ id, ...g.slices[id] })),
    main: g.main, finish: g.finish, unassigned: g.unassigned,
  };
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => Number(n || 0).toLocaleString('en-US');
const mins = (ms) => (ms / 60000).toFixed(1);
const pad = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

// 報告附錄的「用量統計」一節；顏色一律繼承報告（淺色／深色都看得清楚）
export function usageSection(d, now = new Date()) {
  const cells = (x) => `<td>${mins(x.wallMs)}</td><td>${mins(x.activeMs)}</td><td>${num(x.calls)}</td><td>${num(x.cacheWrite)}</td><td>${num(x.cacheRead)}</td><td>${num(x.output)}</td><td>${num(x.total)}</td>`;
  const sub = { ...d.total, calls: 0, cacheWrite: 0, cacheRead: 0, output: 0, total: 0, activeMs: 0 };
  for (const a of d.agents) for (const k of ['calls', 'cacheWrite', 'cacheRead', 'output', 'total', 'activeMs']) sub[k] += a[k];
  const sStarts = d.agents.map((a) => a.start).filter(Number.isFinite), sEnds = d.agents.map((a) => a.end).filter(Number.isFinite);
  sub.wallMs = sStarts.length ? Math.max(...sEnds) - Math.min(...sStarts) : 0;
  const head = '<th>牆鐘(分)</th><th>實際耗時(分)</th><th>呼叫</th><th>快取寫入</th><th>快取讀取</th><th>輸出</th><th>總 token</th>';
  return `${MARK_START}<section class="cc-usage" id="cc-usage"><style>.cc-usage table{border-collapse:collapse;margin:.5em 0 1em;font-variant-numeric:tabular-nums}.cc-usage th,.cc-usage td{border:1px solid color-mix(in srgb,currentColor 25%,transparent);padding:3px 8px;text-align:right;white-space:nowrap}.cc-usage th:first-child,.cc-usage td:first-child,.cc-usage td.ccu-model{text-align:left;white-space:normal}.cc-usage .ccu-note{opacity:.75;font-size:.9em}</style>`
    + `<h3>用量統計</h3><p class="ccu-note">統計至 ${stamp(now)}（工作台指令自動產生，不是 AI 估的；跑這個指令之後的呼叫，例如收尾子代理最後的 commit，不在表內）。實際耗時＝相鄰紀錄間隔加總，單一間隔超過 ${IDLE_CAP / 60000} 分鐘只算 ${IDLE_CAP / 60000} 分鐘；子代理會同時跑，實際耗時加總可能大於牆鐘。總 token 含快取讀取，費用主要看快取寫入與輸出。</p>`
    + `<h4>整輪</h4><table><tr><th></th>${head}</tr><tr><td>主對話</td>${cells(d.main)}</tr><tr><td>子代理（${d.agents.length} 個）</td>${cells(sub)}</tr><tr><th>合計</th>${cells(d.total)}</tr></table>`
    + `<p>opus 佔子代理 token：${d.opusPct == null ? '—' : `${d.opusPct}%`}</p>`
    + `<h4>各子代理</h4><table><tr><th>子代理</th><th>模型</th>${head}</tr>${d.agents.map((a) => `<tr><td>${esc(a.name)}</td><td class="ccu-model">${esc(a.model)}</td>${cells(a)}</tr>`).join('')}</table></section>${MARK_END}`;
}

// 有標記就換掉兩個標記之間（含標記），沒有就放在 </body> 前（再沒有就接在檔尾）；回傳放在哪裡
export function writeUsage(file, block) {
  const html = fs.readFileSync(file, 'utf8');
  const i = html.indexOf(MARK_START), j = i >= 0 ? html.indexOf(MARK_END, i) : -1;
  let out, where;
  if (j >= 0) { out = html.slice(0, i) + block + html.slice(j + MARK_END.length); where = 'marker'; }
  else {
    const b = html.lastIndexOf('</body>');
    out = b >= 0 ? html.slice(0, b) + block + html.slice(b) : html + block;
    where = 'body';
  }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, out);
  fs.renameSync(tmp, file);
  return where;
}
