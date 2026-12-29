// 功能清單（T-013 R1／R2）：讀模組宣告（v2/plugins/<id>/module.json、v2/modules/*.module.json），
// 產生 docs/AI/features.md（鍵名轉中文欄名），並匯出守門測試（v2/test/features-map.test.js）用的檢查函式。
// 改了宣告後重產：node tools/features.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXCLUDED as TEST_EXCLUDED } from './test.mjs';
import { FEATURES_DIR, MARKETPLACE_DIR } from '../v2/core/plugin-roots.js';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FEATURES_MD = 'docs/AI/features.md';
export const KEYS = ['id', 'purpose', 'entry', 'data', 'external', 'files', 'tests', 'docs', 'invariants', 'mergeCandidates'];
export const LABELS = { purpose: '目的', entry: '入口', data: '資料', external: 'app 外讀寫', files: '檔案', tests: '測試', docs: '文件', invariants: '不變量', mergeCandidates: '合併候選' };
const MODULES = 'v2/modules';
const NONE = '無';

const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const rel = (root, f) => path.relative(root, f).split(path.sep).join('/');

/** 全部宣告：插件在前（照資料夾名排序），核心模組在後（照檔名排序）。每份帶 _src（repo 相對路徑）與 _kind（plugin｜module） */
export function loadDecls(root = REPO) {
  const out = [];
  const pdir = path.join(root, FEATURES_DIR);
  for (const d of fs.readdirSync(pdir, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => x.name).sort()) {
    const f = path.join(pdir, d, 'module.json');
    if (fs.existsSync(f)) out.push({ ...readJson(f), _src: rel(root, f), _kind: 'plugin', _dir: d });
  }
  const mdir = path.join(root, MODULES);
  if (fs.existsSync(mdir)) for (const n of fs.readdirSync(mdir).filter((x) => x.endsWith('.module.json')).sort()) {
    const f = path.join(mdir, n);
    out.push({ ...readJson(f), _src: rel(root, f), _kind: 'module', _dir: n.replace(/\.module\.json$/, '') });
  }
  return out;
}

/** 內建插件 id（鎖檔的鍵） */
export const builtinPlugins = (root = REPO) => Object.keys(readJson(path.join(root, MARKETPLACE_DIR, 'manifest-lock.json')));
/** v2/server/index.js 掛上的 mount* 路由群組（照出現順序） */
export const serverMounts = (root = REPO) => [...fs.readFileSync(path.join(root, 'v2/server/index.js'), 'utf8').matchAll(/^\s*(mount\w+)\(app\b/gm)].map((m) => m[1]);

const mountsOf = (d) => (Array.isArray(d.entry) ? d.entry : []).filter((e) => e && e.mount).map((e) => e.mount);

/** 同一組 mount 被多份宣告認領：每組一行錯誤（CLI 檢查用，不需要 index.js 與插件鎖檔） */
export function duplicateMountErrors(decls) {
  const owners = new Map();
  for (const d of decls) for (const m of mountsOf(d)) owners.set(m, [...(owners.get(m) || []), d._src || d.id]);
  return [...owners].filter(([, list]) => list.length > 1).map(([m, list]) => `路由 ${m} 出現在多份宣告：${list.join('、')}`);
}

/** 插件／路由清單對宣告：多出未宣告的、宣告了不存在的、同一組路由歸到兩份宣告，都回一行錯誤 */
export function coverageErrors({ plugins, mounts, decls }) {
  const errs = [];
  const pd = new Set(decls.filter((d) => d._kind === 'plugin').map((d) => d.id));
  for (const p of plugins) if (!pd.has(p)) errs.push(`缺少插件宣告：${p}（補 ${FEATURES_DIR}/${p}/module.json）`);
  for (const id of pd) if (!plugins.includes(id)) errs.push(`插件宣告 ${id} 不在 manifest-lock.json 裡`);
  const owners = new Map();
  for (const d of decls) for (const m of mountsOf(d)) owners.set(m, [...(owners.get(m) || []), d._src || d.id]);
  for (const m of mounts) if (!owners.has(m)) errs.push(`缺少路由宣告：${m}（寫進某份宣告的 entry[].mount）`);
  for (const [m, list] of owners) {
    if (!mounts.includes(m)) errs.push(`宣告了不存在的路由：${m}（${list.join('、')}）`);
    if (list.length > 1) errs.push(`路由 ${m} 出現在多份宣告：${list.join('、')}`);
  }
  return errs;
}

const empty = (v) => v === undefined || v === null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
/** 宣告格式：10 個鍵都在、都不是空的（沒有內容寫字串「無」）；entry 是陣列、路由項目有 mount 與 at。回 [{ id, src, missing, problems }]（只列有錯的） */
export function declErrors(decls) {
  const out = [];
  for (const d of decls) {
    const missing = KEYS.filter((k) => empty(d[k]));
    const problems = [];
    if (!empty(d.entry) && !Array.isArray(d.entry)) problems.push('entry 不是陣列');
    if (Array.isArray(d.entry)) for (const e of d.entry) {
      if (!e || typeof e !== 'object') { problems.push('entry 有不是物件的項目'); continue; }
      if (e.mount && !e.at) problems.push(`entry 的 ${e.mount} 沒有 at`);
      if (!e.mount && !e.what) problems.push('entry 項目要有 mount 或 what');
    }
    if (d._dir && d.id !== d._dir) problems.push(`id ${d.id} 與檔名 ${d._dir} 不同`);
    if (missing.length || problems.length) out.push({ id: d.id || d._src, src: d._src, missing, problems });
  }
  return out;
}

/** 'path'、'path:12'、'path:12-30' → { file, from, to } */
export function parseRef(s) {
  const m = /^(.+?)(?::(\d+)(?:-(\d+))?)?$/.exec(String(s));
  return { file: m[1], from: m[2] ? +m[2] : null, to: m[3] ? +m[3] : m[2] ? +m[2] : null };
}
const lineCount = new Map();
const linesOf = (f) => { if (!lineCount.has(f)) lineCount.set(f, fs.readFileSync(f, 'utf8').split(/\r?\n/).length); return lineCount.get(f); };
/** entry[].at、files[]、external[].at 的證據：檔案存在（repo 相對路徑），有行號的不超過檔案行數 */
export function evidenceErrors(decls, root = REPO) {
  const errs = [];
  for (const d of decls) {
    const refs = [
      ...(Array.isArray(d.entry) ? d.entry.filter((e) => e && e.at).map((e) => e.at) : []),
      ...(Array.isArray(d.files) ? d.files : []),
      ...(Array.isArray(d.external) ? d.external.filter((e) => e && e.at).map((e) => e.at) : []),
    ];
    for (const r of refs) {
      const { file, from, to } = parseRef(r);
      const abs = path.join(root, file);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) { errs.push(`${d._src}：${r} 不存在`); continue; }
      if (from !== null && (from < 1 || to < from || to > linesOf(abs))) errs.push(`${d._src}：${r} 的行號超過檔案行數（${linesOf(abs)} 行）`);
    }
    // 路由的 at 要指到真的掛那組路由的那一行（程式改了行號要跟著改宣告）
    for (const e of Array.isArray(d.entry) ? d.entry : []) {
      if (!e || !e.mount || !e.at) continue;
      const { file, from } = parseRef(e.at), abs = path.join(root, file);
      if (from === null || !fs.existsSync(abs)) continue;
      if (!(fs.readFileSync(abs, 'utf8').split(/\r?\n/)[from - 1] || '').includes(`${e.mount}(`)) errs.push(`${d._src}：${e.at} 那一行不是 ${e.mount}(`);
    }
  }
  return errs;
}

/** 模組與測試的對照（D8）：每份宣告至少一支 v2/test 下存在、而且 npm test 會跑（不在 tools/test.mjs 的 EXCLUDED）的 *.test.js。回錯誤訊息陣列（點名宣告與原因） */
export function testErrors(decls, { root = REPO, excluded = TEST_EXCLUDED } = {}) {
  const errs = [];
  for (const d of decls) {
    const who = `${d.id}（${d._src}）`;
    const ts = Array.isArray(d.tests) ? d.tests : [];
    if (!ts.length) { errs.push(`${who}：沒有測試（tests 是「無」或空的）`); continue; }
    for (const t of ts) {
      if (!/^v2\/test\/[^/]+\.test\.js$/.test(t)) errs.push(`${who}：${t} 不是 v2/test 下的 *.test.js`);
      else if (!fs.existsSync(path.join(root, t))) errs.push(`${who}：${t} 不存在`);
      else if (excluded.has(path.posix.basename(t))) errs.push(`${who}：${t} 被 tools/test.mjs 的 EXCLUDED 排除，npm test 不會跑`);
    }
  }
  return errs;
}

// ── 產生 features.md ──
const code = (s) => '`' + s + '`';
const list = (v, f = (x) => x) => (v === NONE || empty(v) ? NONE : [].concat(v).map(f).join('；'));
const entryText = (e) => (e.mount ? `${code(e.mount)}（${code(e.at)}）` : `${e.what}${e.at ? `（${code(e.at)}）` : ''}`);
const extText = (e) => (typeof e === 'string' ? e : `${e.rw ? `〔${e.rw}〕` : ''}${e.what}${e.at ? `（${code(e.at)}）` : ''}`);
const mergeText = (e) => (typeof e === 'string' ? e : `${code(e.with)}：${e.note}`);
const pathText = (s) => (s === NONE ? s : code(s));
function section(d, level) {
  const rows = [
    ['purpose', d.purpose],
    ['entry', list(d.entry, entryText)],
    ['data', list(d.data)],
    ['external', list(d.external, extText)],
    ['files', list(d.files, pathText)],
    ['tests', list(d.tests, pathText)],
    ['docs', list(d.docs, pathText)],
    ['invariants', list(d.invariants)],
    ['mergeCandidates', list(d.mergeCandidates, mergeText)],
  ];
  return [`${'#'.repeat(level)} ${d.id}`, '', `- 宣告：${code(d._src)}`, ...rows.map(([k, v]) => `- **${LABELS[k]}**：${v}`), ''].join('\n');
}
/** 宣告 → features.md 全文（固定 \n 換行） */
export function renderFeatures(decls) {
  const plugins = decls.filter((d) => d._kind === 'plugin'), modules = decls.filter((d) => d._kind === 'module');
  const owner = [];
  for (const d of decls) for (const e of Array.isArray(d.entry) ? d.entry : []) if (e && e.mount) owner.push({ m: e.mount, at: e.at, id: d.id, kind: d._kind });
  owner.sort((a, b) => parseRef(a.at).from - parseRef(b.at).from);
  const head = [
    '# 功能清單（由模組宣告產生）',
    '',
    `- 涵蓋：${plugins.length} 包內建插件（${code(`${FEATURES_DIR}/<id>/module.json`)}）、${modules.length} 份核心模組（${code('v2/modules/*.module.json')}）、${owner.length} 組 API 路由（${code('v2/server/index.js')} 的 ${code('mount*')}）的歸屬`,
    `- 這份由 ${code('node tools/features.mjs')} 從宣告產生，不要手改；改宣告後重產，${code('v2/test/features-map.test.js')} 會比對是否同步`,
    `- 宣告格式：英文鍵 ${KEYS.map(code).join('、')}；沒有內容寫「無」。路由歸屬寫在 ${code('entry[].mount')}（${code('{"mount":"mountSpec","at":"v2/server/index.js:411"}')}）`,
    '',
    '## 路由歸屬',
    '',
    '| 路由 | 宣告 | 掛載位置 |',
    '|---|---|---|',
    ...owner.map((o) => `| ${code(o.m)} | ${o.kind === 'plugin' ? '插件' : '核心模組'} ${code(o.id)} | ${code(o.at)} |`),
    '',
    '## 內建插件',
    '',
  ];
  return [...head, ...plugins.map((d) => section(d, 3)), '## 核心模組', '', ...modules.map((d) => section(d, 3))].join('\n').replace(/\n+$/, '\n');
}
/** repo 裡的 features.md 與宣告不同步：回錯誤訊息（含重產指令）；同步回 null */
export function syncError(decls, current) {
  const want = renderFeatures(decls);
  if (String(current).replace(/\r\n/g, '\n') === want) return null;
  return `${FEATURES_MD} 與模組宣告不同步：改了宣告要重產，跑 node tools/features.mjs`;
}

const TRUST_RE = /index\.trustMs\s*=/;
const TRUST_SEG = /(沒有監看 1500ms、有監看 10000ms，由 [^（]*（)([^；）]*)(；)/;
const serverFiles = (root) => {
  const dir = path.join(root, 'v2/server'), out = [];
  const walk = (d) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) { if (e.isDirectory()) walk(path.join(d, e.name)); else if (e.name.endsWith('.js')) out.push(path.join(d, e.name)); } };
  walk(dir);
  return out.map((f) => rel(root, f)).sort();
};
/** v2/server 底下實際寫 `index.trustMs =` 的行（不含純註解行），回 ['檔:行', …]（照檔名、行號排序） */
export function trustMsLines(root = REPO) {
  const out = [];
  for (const f of serverFiles(root)) {
    fs.readFileSync(path.join(root, f), 'utf8').split(/\r?\n/).forEach((l, i) => { if (TRUST_RE.test(l) && !/^\s*\/\//.test(l)) out.push(`${f}:${i + 1}`); });
  }
  return out;
}
/**
 * conversations 宣告的信任時間行號：掃描實際出現處。宣告引用的檔裡找不到 `index.trustMs =` 的行就丟錯（錯誤訊息含 trustMs 與檔路徑），
 * 不靜默略過。回 { text, changed }；text 是改好的宣告原文（沒引用段落時原樣回）
 */
export function trustMsSync(root, raw) {
  const m = TRUST_SEG.exec(raw);
  if (!m) return { text: raw, changed: false };
  const refs = m[2].split('、').map((s) => s.trim()).filter(Boolean);
  for (const r of refs) {
    const { file } = parseRef(r);
    const abs = path.join(root, file);
    if (!fs.existsSync(abs)) throw new Error(`trustMs：宣告引用的 ${file} 不存在`);
    if (!fs.readFileSync(abs, 'utf8').split(/\r?\n/).some((l) => TRUST_RE.test(l) && !/^\s*\/\//.test(l))) throw new Error(`trustMs：${file} 找不到 index.trustMs = 的行（宣告引用了它；監看邏輯搬走後請改宣告）`);
  }
  const hits = trustMsLines(root);
  if (!hits.length) throw new Error('trustMs：v2/server 底下找不到任何 index.trustMs = 的行');
  const text = raw.replace(TRUST_SEG, `$1${hits.join('、')}$3`);
  return { text, changed: text !== raw };
}

/** --sync-lines：把每份宣告 entry[].mount 的 at 改成那組路由目前所在的行（index.js 改過行號後用）；回改了幾處 */
export function syncMountLines(root = REPO) {
  let n = 0;
  const decls = loadDecls(root), pending = [];
  for (const d of decls) {
    const f = path.join(root, d._src), raw = fs.readFileSync(f, 'utf8');
    let out = raw;
    for (const e of d.entry || []) {
      if (!e.mount || !e.at) continue;
      const { file } = parseRef(e.at);
      const i = fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/).findIndex((l) => new RegExp(`^\\s*${e.mount}\\(`).test(l));
      if (i < 0 || e.at === `${file}:${i + 1}`) continue;
      out = out.replace(`"at": "${e.at}"`, `"at": "${file}:${i + 1}"`); n++;
    }
    // conversations 的信任時間（AC1.4）：掃描 v2/server 實際出現處；找不到就丟錯（先全部算完才寫檔，出錯時不改任何宣告）
    if (d.id === 'conversations') {
      const r = trustMsSync(root, out);
      if (r.changed) { out = r.text; n++; }
    }
    if (out !== raw) pending.push([f, out]);
  }
  for (const [f, out] of pending) fs.writeFileSync(f, out);
  return n;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ri = process.argv.indexOf('--root'), root = ri > 0 ? path.resolve(process.argv[ri + 1]) : REPO; // --root：測試用，在暫存目錄放假檔驗證
  if (process.argv.includes('--sync-lines')) {
    try { console.log(`已更新 ${syncMountLines(root)} 處路由行號`); } catch (e) { console.error(e.message); process.exit(1); }
  }
  const decls = loadDecls(root);
  const errs = [...declErrors(decls).map((e) => `${e.src}：缺 ${e.missing.join('、') || '—'} ${e.problems.join('；')}`), ...evidenceErrors(decls, root), ...duplicateMountErrors(decls)];
  if (errs.length) { console.error(errs.join('\n')); process.exitCode = 1; }
  fs.writeFileSync(path.join(root, FEATURES_MD), renderFeatures(decls));
  console.log(`已產生 ${FEATURES_MD}（${decls.length} 份宣告）`);
}
