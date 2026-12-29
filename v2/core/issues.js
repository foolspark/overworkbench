// 跨對話待辦。真相來源＝各工作目錄的 ISSUES.md，Claude 與 App 共同維護。
// 一行一條：- [狀態] ID 〔負責〕〔類型〕標題｜優先：高｜下一步：…｜完成：…｜等待：ID｜結論：…
//   結論＝結案（完成／取消）時寫的一句話，解析成 it.result
//   狀態 [ ] 待辦 [~] 進行中 [?] 等待／待決定 [x] 完成 [-] 取消；負責 我／Claude／外部：誰；類型 bug／決策／執行／回報／驗證／文件
// 「📌 接續」的待辦段用同一種行格式，parseIssueLine 兩邊共用。
// App 改檔一律「重讀最新 → 只改那一行的狀態符號 → 原子寫入」，不重寫其他行（Claude 可能同時在改）。
// 行格式改了要同步 v2/plugins/handoff/claude/scripts 兩支 hook 的 ISSUE_RE。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { BACKUP_DIR, folderOf } from './paths.js';
import { writeTextAtomic } from './store.js';

export const ISSUES_FILE = 'ISSUES.md';
// 已結案的條目由 cc-handoff 的 SessionStart hook（issues-hint.cjs）搬到這裡；讀取時歸檔在前、ISSUES.md 在後（同 id 以 ISSUES.md 為準）
export const ARCHIVE_FILE = 'ISSUES-archive.md';
/** 兩份合起來的文字（同步讀，給 spec 查編號與待確認用）；ISSUES.md 不存在回 null */
export function readAllText(dir) {
  let main;
  try { main = fs.readFileSync(path.join(dir, ISSUES_FILE), 'utf8'); } catch { return null; }
  let arch = '';
  try { arch = fs.readFileSync(path.join(dir, ARCHIVE_FILE), 'utf8'); } catch { /* 沒有歸檔 */ }
  return arch ? `${arch}\n${main}` : main;
}
export const STATUS_OF = { ' ': 'todo', '~': 'doing', '?': 'wait', x: 'done', X: 'done', '-': 'cancel' };
export const SYMBOL_OF = { todo: ' ', doing: '~', wait: '?', done: 'x', cancel: '-' };
export const OPEN = new Set(['todo', 'doing', 'wait']);
const KIND_OF = { bug: 'bug', 錯誤: 'bug', 決策: '決策', 決定: '決策', 執行: '執行', 回報: '回報', 驗證: '驗證', 測試: '驗證', 文件: '文件' };
const PRIO_OF = { 高: '高', 中: '中', 低: '低', high: '高', medium: '中', low: '低' };
export const ID_RE = /^[A-Za-z][A-Za-z0-9]{0,11}-\d{1,4}$/;
const LINE_RE = /^\s*(?:[-*+]\s*)?\[([ xX~?-])\]\s*([A-Za-z][A-Za-z0-9]{0,11}-\d{1,4})(?![\w-])\s*(.*)$/;
const MAX_BYTES = 2 * 1024 * 1024;

// 負責人標籤：我／Claude／外部（：誰）；其他名字（〔設計師〕）視為外部
export function ownerOf(tag) {
  const t = String(tag || '').trim();
  if (/^(我|使用者|你|user|me)$/i.test(t)) return { owner: 'me', ownerName: '' };
  if (/^(claude|ai)$/i.test(t)) return { owner: 'claude', ownerName: '' };
  const m = t.match(/^外部\s*(?:[：:]\s*(.*))?$/);
  if (m && /^(使用者|用戶|我|你)$/.test((m[1] || '').trim())) return { owner: 'me', ownerName: '' }; // 〔外部：使用者〕是誤標，本人就是〔我〕
  return m ? { owner: 'ext', ownerName: (m[1] || '').trim() } : null;
}

export function parseIssueLine(line) {
  const m = String(line || '').match(LINE_RE);
  if (!m) return null;
  const it = { id: m[2].toUpperCase(), status: STATUS_OF[m[1]], owner: '', ownerName: '', kind: '', title: '', priority: '', next: '', doneWhen: '', blockedBy: '', result: '', note: '', spec: '' };
  let rest = m[3];
  for (let tm; (tm = rest.match(/^〔([^〕]*)〕\s*/));) {
    rest = rest.slice(tm[0].length);
    const tag = tm[1].trim(), low = tag.toLowerCase();
    const wait = tag.match(/^等待\s*[：:]?\s*(.*)$/);
    if (KIND_OF[low]) it.kind = KIND_OF[low];
    else if (PRIO_OF[low]) it.priority = PRIO_OF[low];
    else if (wait) it.blockedBy = wait[1].trim();
    else if (!it.owner) Object.assign(it, ownerOf(tag) || { owner: 'ext', ownerName: tag });
    else it.note = [it.note, tag].filter(Boolean).join('；');
  }
  const [title, ...segs] = rest.split('｜');
  it.title = title.trim();
  for (const s of segs) {
    const kv = s.match(/^\s*([^：:\s]{1,6})\s*[：:]\s*(.*)$/);
    const k = kv ? kv[1] : '', v = kv ? kv[2].trim() : s.trim();
    if (k === '優先') it.priority = PRIO_OF[v.toLowerCase()] || v;
    else if (k === '下一步') it.next = v;
    else if (k === '完成' || k === '完成判準') it.doneWhen = v;
    else if (k === '等待' || k === '依賴') it.blockedBy = v;
    else if (k === '結論') it.result = v;
    else if (k === '負責') Object.assign(it, ownerOf(v) || { owner: 'ext', ownerName: v });
    else if (k === '類型') it.kind = KIND_OF[v.toLowerCase()] || v;
    else if (k.toLowerCase() === 'spec') { // 需求 → Spec 產出的規格檔（相對 ISSUES.md 所在目錄）
      // 路徑只取到 .md：Claude 常在後面補註（例：「….md（v1.1）」），補註併進 note
      const pm = v.match(/^(.+?\.md)(?![\w.])\s*(.*)$/i);
      it.spec = pm ? pm[1].trim() : v;
      if (pm && pm[2].trim()) it.note = [it.note, pm[2].trim()].filter(Boolean).join('；');
    }
    else if (s.trim()) it.note = [it.note, s.trim()].filter(Boolean).join('；');
  }
  return it;
}

// 句尾「（是／否）」「(A/B/C)」→ 可直接點的回覆選項（接續的下一步與待確認共用）
// question＝句尾括號前是問句；relaxQuestion（只有接續的下一步會傳）時問句後的一般選項不限字數
export function optionsOf(text, { relaxQuestion = false } = {}) {
  const m = text.match(/[（(]([^（）()]+)[）)]\s*[。.]?$/);
  const question = !!m && /[？?]$/.test(text.slice(0, m.index).trim());
  const options = m && splitOptions(m[1], relaxQuestion && question ? Infinity : 20);
  return options ? { text: text.slice(0, m.index).trim(), options, question } : { text, options: [], question };
}
// 「A 改用…／B …／C …」這種帶代號的方案可以比較長；一般選項（是／否）維持短句
const LABEL_RE = /^[A-Z](?=[\s.、:：（()）｜，,；;]|$)/;
function splitOptions(inner, plainMax = 20) {
  if (!/[／/]/.test(inner)) return null;
  // 只在最外層的斜線切：方案說明裡的「（…）」不拆開
  const parts = []; let depth = 0, cur = '', sep = '';
  for (const ch of inner) {
    if ('（('.includes(ch)) depth++; else if ('）)'.includes(ch)) depth = Math.max(0, depth - 1);
    if (!depth && '／/'.includes(ch)) { parts.push({ sep, text: cur.trim() }); cur = ''; sep = ch; } else cur += ch;
  }
  parts.push({ sep, text: cur.trim() });
  // 帶代號的方案說明裡也會有斜線（「B6／B12 一併修正」）：不是代號開頭的片段併回前一個方案
  const options = [];
  for (const p of parts) {
    if (options.length && LABEL_RE.test(options[0]) && !LABEL_RE.test(p.text)) options[options.length - 1] += p.sep + p.text;
    else options.push(p.text);
  }
  const xs = options.filter(Boolean), labeled = xs.every((x) => LABEL_RE.test(x));
  return xs.length >= 2 && xs.length <= (labeled ? 8 : 6) && xs.every((x) => x.length <= (labeled ? 150 : plainMax)) ? xs : null;
}
// 最外層的括號群組（可巢狀）：[{ start, end, inner }]
function topGroups(s) {
  const out = []; let depth = 0, start = -1;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if ('（('.includes(ch)) { if (!depth++) start = i; }
    else if ('）)'.includes(ch) && depth && !--depth) out.push({ start, end: i + 1, inner: s.slice(start + 1, i) });
  }
  return out;
}

// 待確認題：「問題（A …／B …）預設：B｜理由 → 已回覆的答案」。
// 句尾括號後面可接「預設：…」（AI 推薦，不代表已答）與「→ …」（已回覆）；沒有括號也可只寫「預設：…」。
const ASK_TAIL_RE = /^\s*[。.]?\s*(?:預設\s*[：:]\s*([^→]*?))?\s*(?:→\s*(.*?))?\s*$/;
const keyOf = (s) => (String(s).match(LABEL_RE) || [''])[0];
const matchOpt = (options, s) => (s ? options.find((o) => o === s) || (keyOf(s) && options.find((o) => keyOf(o) === keyOf(s))) || options.find((o) => s.startsWith(o)) || '' : '');
// answerOpt 只回選項代號（「B png」→「B」）；選項沒有代號時回完整文字（T-006 D25、D26）。defOpt 照舊回完整選項（D27）
const answerOptOf = (options, s) => { const o = matchOpt(options, s); return keyOf(o) || o; };
// 全自動開發照推薦先套用的缺口題（「預設：…｜已自動套用」，沒有「→」）：answer 仍為空，另標 settled——
// 介面收成一行可改答案，但不算要人回覆的題
export const askPending = (q) => !q.answer && !q.settled;
export function askOf(raw) {
  const q = askOfRaw(raw);
  return !q.answer && /已自動套用/.test(q.def) ? { ...q, settled: true } : q;
}
function askOfRaw(raw) {
  const s = String(raw || '').trim();
  let loose = null; // 選項拆不出來但括號後有「→ …」：仍記成已回覆
  for (const g of topGroups(s)) {
    const tail = s.slice(g.end).match(ASK_TAIL_RE);
    if (!tail) continue;
    const options = splitOptions(g.inner), def = (tail[1] || '').trim(), answer = (tail[2] || '').trim();
    if (options) return { text: s.slice(0, g.start).trim(), options, def, defOpt: matchOpt(options, def), answer, answerOpt: answerOptOf(options, answer) };
    if (answer && !loose) loose = { text: s.slice(0, s.indexOf('→', g.end)).trim(), options: [], def, defOpt: '', answer, answerOpt: '' };
  }
  if (loose) return loose;
  const d = s.match(/\s*預設\s*[：:]\s*([^→]+?)\s*$/);
  return d ? { text: s.slice(0, d.index).trim(), options: [], def: d[1], defOpt: '', answer: '', answerOpt: '' } : { ...optionsOf(s), def: '', defOpt: '', answer: '', answerOpt: '' };
}
// 一次回好幾題（某題寫「→ 18 A／19 A／20 B」）：把答案分到各題；那題自己有答案的不覆蓋
function spreadAnswers(asks) {
  asks.forEach((q, i) => {
    const parts = (q.answer.replace(/[（(][^（）()]*[）)]\s*$/, '').match(/^\s*\d{1,2}\s*[A-Z]\b[^／/]*(?:[／/]\s*\d{1,2}\s*[A-Z]\b[^／/]*)+$/) || [])[0];
    if (!parts) return;
    for (const p of parts.split(/[／/]/)) {
      const [, n, a] = p.trim().match(/^(\d{1,2})\s*(.+)$/), t = asks[n - 1];
      if (!t) continue;
      if (n - 1 === i) { q.answer = a.trim(); q.answerOpt = answerOptOf(q.options, q.answer); }
      else if (!t.answer) { t.answer = `${a.trim()}（見第 ${i + 1} 題）`; t.answerOpt = answerOptOf(t.options, a.trim()); }
    }
  });
  return asks;
}
// 〔驗證〕類 issue 裡沒寫選項的題＝實測題，補上 符合／不符合／沒測到；有自己方案的決策題（A／B／C）不補
const VERIFY_OPTS = ['符合', '不符合', '沒測到'];
function withVerify(it, asks) {
  if (it.kind !== '驗證') return asks;
  return asks.map((q) => (q.options.length ? q : { ...q, options: [...VERIFY_OPTS] }));
}

// 要使用者回覆的問題寫在 issue 行底下的縮排區塊，解析成 it.asks：
//   - [?] AB-3 〔我〕〔決策〕標題｜下一步：回覆下方 2 個待確認
//     - 待確認：
//       1. 問題（背景＋選項）
//       2. …
// 比 issue 行縮排更深、到下一個 issue 行或縮排回退為止；編號項各算一題，沒編號的續行併進上一題。
// ASK_HEAD_RE 要與 handoff-guard.cjs 同步。
const ASK_HEAD_RE = /^\s*(?:[-*+]\s*)?待確認\s*[：:]?\s*$/;
const ASK_ITEM_RE = /^\s*(?:[-*+]\s*)?(?:\d{1,2}[.、)]\s*)(.+)$/;
const indentOf = (line) => line.match(/^\s*/)[0].replace(/\t/g, '    ').length;

// T-005 驗證題子行：題目底下帶列點與標籤的「- 前置：」「- 步驟 n：」「- 預期 n：」（冒號全形半形都收、數字前空白可省；
// 全形數字、沒有列點的不算）。子行用換行接進題目，askOf 之後再拆成 q.lines；不帶標籤的續行照舊用空白併進目前最後一行。
// 判定規則要與 handoff-guard.cjs 同步。
const SUB_RE = /^\s*[-*+]\s*(前置|步驟\s*\d{1,2}|預期(?:\s*\d{1,2})?)\s*[：:]\s*(.*)$/;
const VERIFY_REF_RE = /[（(]\s*驗證預期\s*([\d\s、,，]+?)\s*[）)]\s*$/;
const subLabel = (s) => { const m = s.match(/^(前置|步驟|預期)\s*(\d*)$/); return m[2] ? `${m[1]} ${Number(m[2])}` : m[1]; };
// 以 ACx.y 開頭、至少一行子行的題目才檢查（沒有子行的舊題一律不標）；80 字只算標籤後的內文，不含（驗證預期 n）
export function verifyBad(q) {
  if (!/^AC\d+\.\d+/.test(q.text) || !q.lines.length) return [];
  const bad = [];
  if (/AC\d+\.\d+|(?<![A-Za-z])B\d+\b/.test(q.text.replace(/^AC\d+\.\d+/, ''))) bad.push('一題放了多個 AC');
  const steps = q.lines.filter((l) => l.label.startsWith('步驟')), exps = q.lines.filter((l) => l.label.startsWith('預期'));
  if (!steps.length) bad.push('缺步驟');
  if (!exps.length) bad.push('缺預期');
  if (!q.options.length) bad.push('缺選項');
  if (q.lines.some((l) => [...l.text.replace(VERIFY_REF_RE, '').trim()].length > 80)) bad.push('子行超過 80 字');
  const nums = exps.map((l) => Number(l.label.split(' ')[1]) || 0);
  if (nums.some((n, i) => n !== i + 1)) bad.push('預期沒編號或編號不連續');
  const refs = steps.flatMap((l) => ((l.text.match(VERIFY_REF_RE) || [])[1] || '').split(/[\s、,，]+/).filter(Boolean).map(Number));
  if (refs.some((n) => !nums.includes(n))) bad.push('步驟指到不存在的預期');
  if (nums.some((n) => n && !refs.includes(n))) bad.push('有預期沒有步驟驗證');
  return bad;
}
function withLines(q) {
  const [text, ...rest] = q.text.split('\n');
  const lines = rest.map((l) => { const i = l.indexOf('：'); return { label: l.slice(0, i), text: l.slice(i + 1).trim() }; });
  const out = { ...q, text: text.trim(), lines };
  return { ...out, bad: verifyBad(out) };
}

// 同 id 多行（Claude 追加而不是改原行）→ 以後面的為準，缺的欄位沿用前面。
export function parseIssues(text) {
  const byId = new Map();
  let cur = null;
  String(text || '').split(/\r?\n/).forEach((line, i) => {
    const it = parseIssueLine(line);
    if (!it) {
      if (!cur || !line.trim()) return;
      if (indentOf(line) <= cur.indent) { cur = null; return; }
      if (ASK_HEAD_RE.test(line)) { cur.inAsk = true; cur.asks.length = 0; return; }
      if (!cur.inAsk) return;
      const sub = cur.asks.length && line.match(SUB_RE);
      if (sub) { cur.asks[cur.asks.length - 1] += `\n${subLabel(sub[1])}：${sub[2].trim()}`; return; }
      const m = line.match(ASK_ITEM_RE);
      if (m) cur.asks.push(m[1].trim());
      else if (cur.asks.length) cur.asks[cur.asks.length - 1] += ' ' + line.trim();
      else cur.asks.push(line.trim().replace(/^[-*+]\s*/, ''));
      return;
    }
    const prev = byId.get(it.id);
    const merged = prev ? { ...prev, status: it.status, line: i } : { ...it, asks: [], line: i };
    if (prev) for (const [k, v] of Object.entries(it)) if (v) merged[k] = v;
    byId.set(it.id, merged);
    cur = { indent: indentOf(line), inAsk: false, asks: merged.asks = [...merged.asks] };
  });
  return [...byId.values()].map((it) => ({ ...it, asks: withVerify(it, spreadAnswers(it.asks.map(askOf))).map(withLines) }));
}

export function stats(items) {
  const s = { total: items.length, open: 0, closed: 0, me: 0, claude: 0, ext: 0, other: 0 };
  for (const it of items) {
    if (!OPEN.has(it.status)) { s.closed++; continue; }
    s.open++; s[['me', 'claude', 'ext'].includes(it.owner) ? it.owner : 'other']++;
  }
  return s;
}

const cache = new Map();
export async function readDir(dir) {
  const file = path.join(dir, ISSUES_FILE);
  let st; try { st = await fsp.stat(file); } catch { cache.delete(file); return null; }
  if (!st.isFile() || st.size > MAX_BYTES) return null;
  const arch = path.join(dir, ARCHIVE_FILE);
  const ast = await fsp.stat(arch).catch(() => null);
  const aKey = ast?.isFile() && ast.size <= MAX_BYTES ? `${ast.mtimeMs}:${ast.size}` : '';
  let c = cache.get(file);
  if (!c || c.mtimeMs !== st.mtimeMs || c.size !== st.size || c.aKey !== aKey) {
    const main = parseIssues(await fsp.readFile(file, 'utf8'));
    // 同 id 兩邊都有時以 ISSUES.md 為準；歸檔的項目標 archived（line 是歸檔檔裡的行號），排在前面照檔案順序
    const ids = new Set(main.map((it) => it.id));
    const old = aKey ? parseIssues(await fsp.readFile(arch, 'utf8')).filter((it) => !ids.has(it.id)).map((it) => ({ ...it, archived: true })) : [];
    c = { mtimeMs: st.mtimeMs, size: st.size, aKey, items: [...old, ...main] };
    cache.set(file, c);
  }
  return { dir, file, mtimeMs: c.mtimeMs, items: c.items, stats: stats(c.items) };
}

// 只換那個 id 每一行的狀態符號；其餘位元組（含換行格式）原樣保留
export async function setStatus(dir, id, status) {
  if (!(status in SYMBOL_OF)) throw new Error('未知的狀態：' + status);
  const ID = String(id || '').toUpperCase();
  if (!ID_RE.test(ID)) throw new Error('issue 編號格式不對');
  const file = path.join(dir, ISSUES_FILE);
  const text = await fsp.readFile(file, 'utf8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  let hit = 0;
  for (let i = 0; i < lines.length; i++) {
    const it = parseIssueLine(lines[i]);
    if (it && it.id === ID) { lines[i] = lines[i].replace(/\[[ xX~?-]\]/, `[${SYMBOL_OF[status]}]`); hit++; }
  }
  if (!hit) {
    if (!(await fromArchive(dir, ID, status))) throw new Error(`ISSUES.md 裡找不到 ${ID}（可能剛被改掉，請重新整理）`);
    return readDir(dir);
  }
  await writeBacked(dir, file, text, lines.join(eol));
  return readDir(dir);
}

// 歸檔裡的項目改狀態：改回未完成就把整組（issue 行＋底下縮排的子行）搬回 ISSUES.md 檔尾，否則就地改符號
async function fromArchive(dir, ID, status) {
  const arch = path.join(dir, ARCHIVE_FILE);
  let text; try { text = await fsp.readFile(arch, 'utf8'); } catch { return false; }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/), keep = [], block = [];
  let own = null;
  for (const l of lines) {
    const it = parseIssueLine(l);
    if (it) own = it.id === ID ? indentOf(l) : null;
    else if (own !== null && l.trim() && indentOf(l) <= own) own = null;
    if (own !== null && (it || l.trim())) block.push(it ? l.replace(/\[[ xX~?-]\]/, `[${SYMBOL_OF[status]}]`) : l);
    else keep.push(l);
  }
  if (!block.length) return false;
  if (!OPEN.has(status)) {
    await writeBacked(dir, arch, text, lines.map((l) => (parseIssueLine(l)?.id === ID ? l.replace(/\[[ xX~?-]\]/, `[${SYMBOL_OF[status]}]`) : l)).join(eol));
    return true;
  }
  const file = path.join(dir, ISSUES_FILE);
  const main = await fsp.readFile(file, 'utf8');
  const meol = main.includes('\r\n') ? '\r\n' : '\n';
  await writeBacked(dir, file, main, main.replace(/\s*$/, meol) + block.join(meol) + meol);
  await writeBacked(dir, arch, text, keep.join(eol));
  return true;
}

// 有變才寫：舊內容先備份到 edit-backups，再原子寫入
async function writeBacked(dir, file, text, out) {
  if (out === text) return false;
  if (text) {
    await fsp.mkdir(BACKUP_DIR, { recursive: true });
    await fsp.writeFile(path.join(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}__${folderOf(dir).slice(-60)}__${path.basename(file)}`), text, 'utf8');
  }
  await writeTextAtomic(file, out);
  return true;
}

// ── 需求 → Spec 的 ticket ──
// 產出 spec 時在目標專案的 ISSUES.md 記一行（編號＝ticket 編號，commit 標記 [T-001 AC1.1] 也用同一個）：
//   - [ ] T-001 〔Claude〕〔執行〕標題｜優先：中｜下一步：…｜完成：…｜spec：docs/specs/T-001_標題.md
//     - 待確認：（全自動模式先套 AI 建議的決策，讓人回頭確認）
// 已經有同編號的行（例：拿既有 issue 的編號跑 spec）就不另開，只在第一行補上／換掉「｜spec：」欄位。
// 沒有 ISSUES.md 就建一份。寫入規則同 setStatus：重讀最新、只動該行或附加在檔尾、備份、原子寫入。
export async function upsertSpecTicket(dir, { id, title, spec, acCount = 0, asks = [], unpassed = false }) {
  const ID = String(id || '').toUpperCase();
  if (!ID_RE.test(ID)) return { skipped: `編號 ${id} 不是待辦的格式（例：T-001），沒有寫進 ISSUES.md` };
  const file = path.join(dir, ISSUES_FILE);
  let text = ''; try { text = await fsp.readFile(file, 'utf8'); } catch { /* 沒有檔：新建 */ }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text ? text.split(/\r?\n/) : ['# ISSUES', ''];
  const specRel = String(spec || '').replace(/\\/g, '/');
  const i = lines.findIndex((l) => parseIssueLine(l)?.id === ID);
  let created = false;
  if (i >= 0) {
    // CC-58：同編號已經對應另一份還存在的 spec ＝撞號（不同需求拿到同一個編號），不覆蓋，回報讓人改號
    const cur = parseIssueLine(lines[i])?.spec;
    if (cur && cur.replace(/\\/g, '/') !== specRel && await fsp.access(path.join(dir, cur)).then(() => true, () => false)) {
      return { skipped: `編號 ${ID} 在 ISSUES.md 已對應另一份 spec（${cur}），沒有覆蓋；請把這份 spec 改用新編號` };
    }
    const l = lines[i].replace(/｜\s*spec\s*[：:][^｜]*/i, '');
    lines[i] = `${l.replace(/\s+$/, '')}｜spec：${specRel}`;
  } else {
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    const clean = (s) => String(s || '').replace(/[｜\r\n]+/g, ' ').trim();
    const ask = asks.filter(Boolean).slice(0, 9);
    // 規格階段已照 AI 建議定案的題（帶「→」）只留紀錄、可推翻，不算要回覆的題數
    const open = ask.filter((a) => askPending(askOf(clean(a)))).length;
    // T-024 R6：第 5 步審查沒通過（照樣寫檔）時標 [?]，下一步先叫人用「調整」修掉 ❌ 項目
    const fix = unpassed ? 'spec 審查沒通過，先用需求規格的「調整」修掉 ❌ 項目，' : '';
    lines.push(`- [${open || unpassed ? '?' : ' '}] ${ID} 〔Claude〕〔執行〕${clean(title) || '未命名需求'}｜優先：中｜下一步：${fix}${open ? `回覆下方 ${open} 個待確認，再照 spec 從 S1 開始開發` : `${fix ? '再' : ''}照 spec 從 S1 開始開發`}｜完成：spec 的 ${acCount || '全部'} 條 AC 都有 commit 與驗證證據，回顧文件已寫（docs/specs/${ID}_回顧.md）｜spec：${specRel}`);
    if (ask.length) { lines.push('  - 待確認：'); ask.forEach((a, k) => lines.push(`    ${k + 1}. ${clean(a)}`)); }
    lines.push('');
    created = true;
  }
  await writeBacked(dir, file, text, lines.join(eol));
  return { file, id: ID, created };
}

// 調整升版後同步那一行（T-018 R1）：補上或換掉「｜版本：v1.n」（只留一個），這次調整新產生的未確認題接在待確認區塊後面；
// 沒有那一行就不新建，回 skipped
export async function syncSpecTicket(dir, { id, version, asks = [] }) {
  const ID = String(id || '').toUpperCase();
  const file = path.join(dir, ISSUES_FILE);
  let text = ''; try { text = await fsp.readFile(file, 'utf8'); } catch { /* 沒有檔 */ }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const i = text ? lines.findIndex((l) => parseIssueLine(l)?.id === ID) : -1;
  if (i < 0) return { skipped: `ISSUES.md 沒有 ${ID} 那一行，沒有同步版本` };
  const clean = (s) => String(s || '').replace(/[｜\r\n]+/g, ' ').trim();
  const base = lines[i].replace(/｜\s*版本\s*[：:][^｜]*/g, '').replace(/\s+$/, '');
  lines[i] = `${base}｜版本：${version}`;
  const ask = asks.filter(Boolean);
  if (ask.length) {
    let j = i + 1;
    while (j < lines.length && /^\s+\S/.test(lines[j])) j++;
    const block = lines.slice(i + 1, j);
    const head = block.findIndex((l) => /^\s*-\s*待確認\s*[：:]?\s*$/.test(l));
    const n = head < 0 ? 0 : block.slice(head + 1).filter((l) => /^\s{4}\d+\.\s/.test(l)).length;
    const add = [...(head < 0 ? ['  - 待確認：'] : []), ...ask.map((a, k) => `    ${n + k + 1}. ${clean(a)}`)];
    lines.splice(j, 0, ...add);
  }
  await writeBacked(dir, file, text, lines.join(eol));
  return { file, id: ID, version };
}

// T-029 R5：在該票的「  - 待確認：」區塊尾端加一題（沒有區塊就先建），回傳題號。
// 題寫成 4 格縮排「<n>. <text>」，sub 每條 6 格縮排原文；同題文＋同子行已存在就不寫檔、回既有題號。
// 失敗拋 Error（BAD_TEXT／ARCHIVED／NOT_FOUND），不寫任何檔；不碰「｜版本：」欄，也不寫 ISSUES-archive.md。
export async function addAsk(dir, id, { text, sub = [] } = {}) {
  const err = (code, msg) => Object.assign(new Error(msg), { code });
  // 「｜」照收：缺口題句尾就是「預設：代號｜理由：…｜已自動套用」（CC-132；題目是縮排子行，不會被當成 issue 欄位）
  const bad = (s) => typeof s !== 'string' || /[\r\n]/.test(s);
  const t = typeof text === 'string' ? text.trim() : '';
  const subs = Array.isArray(sub) ? sub : [sub];
  if (!t || bad(text) || subs.some(bad)) throw err('BAD_TEXT', '題文或子行不能是空的、不能含換行');
  const ID = String(id || '').toUpperCase();
  const file = path.join(dir, ISSUES_FILE);
  let src = null; try { src = await fsp.readFile(file, 'utf8'); } catch { /* 沒有檔 */ }
  const lines = src === null ? [] : src.split(/\r?\n/);
  const i = lines.findIndex((l) => parseIssueLine(l)?.id === ID);
  if (i < 0) {
    let arch = ''; try { arch = await fsp.readFile(path.join(dir, ARCHIVE_FILE), 'utf8'); } catch { /* 沒有歸檔 */ }
    if (arch.split(/\r?\n/).some((l) => parseIssueLine(l)?.id === ID)) throw err('ARCHIVED', `${ID} 只在 ${ARCHIVE_FILE}，不能直接加題；先把該票改回未完成（setStatus 會把它搬回 ${ISSUES_FILE}）`);
    throw err('NOT_FOUND', `${ISSUES_FILE} 與 ${ARCHIVE_FILE} 都找不到 ${ID}`);
  }
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  let j = i + 1;
  while (j < lines.length && /^\s+\S/.test(lines[j])) j++;
  const head = lines.slice(i + 1, j).findIndex((l) => /^\s*-\s*待確認\s*[：:]?\s*$/.test(l));
  const wantSub = subs.map((s) => s.trim());
  let max = 0, end = j;
  if (head >= 0) {
    const h = i + 1 + head, hi = indentOf(lines[h]);
    end = h + 1;
    let cur = null; // { n, text, subs }
    const done = [];
    while (end < j && indentOf(lines[end]) > hi) {
      const m = lines[end].match(/^\s{4}(\d+)\.\s+(.*)$/);
      if (m) { cur = { n: Number(m[1]), text: m[2].trim(), subs: [] }; done.push(cur); max = Math.max(max, cur.n); }
      else if (cur) cur.subs.push(lines[end].trim());
      end++;
    }
    const dup = done.find((q) => q.text === t && q.subs.length === wantSub.length && q.subs.every((s, k) => s === wantSub[k]));
    if (dup) return dup.n;
  }
  const n = max + 1;
  lines.splice(end, 0, ...(head < 0 ? ['  - 待確認：'] : []), `    ${n}. ${t}`, ...subs.map((s) => `      ${s}`));
  await writeBacked(dir, file, src, lines.join(eol));
  return n;
}

// AC 進度：spec 檔追溯表裡的 [ID ACx.y] 標記＝總數；git log 訊息裡出現過的，加上本機切片 JSON 回報過的（CC-141）＝已完成。
// commit 可以一次帶多個（[T-001 AC1.1 AC1.2]、[T-001 AC1.1, AC1.2]）。以 spec 檔 mtime＋HEAD 當快取鍵。
const acCache = new Map();
const AC_RE = /AC\d+\.\d+/g;
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export async function acProgress(dir, it, { git = gitOut } = {}) {
  if (!it?.spec) return null;
  const file = path.resolve(dir, it.spec);
  if (path.relative(dir, file).startsWith('..')) return null; // 只讀專案裡的檔
  let st; try { st = await fsp.stat(file); } catch { return { missing: true }; }
  const head = (await git(dir, ['rev-parse', 'HEAD'])).trim();
  const slices = await sliceAcs(path.join(path.dirname(file), `${it.id}_evidence`, 'slices'));
  const key = `${file}|${it.id}`, sig = `${st.mtimeMs}|${head}|${slices.sig}`;
  const c = acCache.get(key);
  if (c && c.sig === sig) return c.v;
  const tagRe = new RegExp(`\\[${escRe(it.id)}\\s+([^\\]]+)\\]`, 'gi');
  const pick = (s) => { const out = new Set(); for (const m of String(s).matchAll(tagRe)) for (const a of m[1].match(AC_RE) || []) out.add(a); return out; };
  const md = await fsp.readFile(file, 'utf8');
  const all = pick(md);
  const log = head ? await git(dir, ['log', '--format=%B', '--fixed-strings', `--grep=[${it.id} `, '-n', '500']) : '';
  const done = [...new Set([...pick(log), ...slices.ids])].filter((a) => all.has(a));
  // 每條 AC 在驗什麼：spec「驗收條件」段的「- **AC1.1**（正向）Given … When … Then …」，待辦區展開時列出來，不用回去翻 spec
  const doneSet = new Set(done), items = [];
  for (const m of md.matchAll(/^\s*[-*]\s*\*\*(AC\d+\.\d+)\*\*\s*(?:[（(]([^）)]*)[）)])?\s*(.*)$/gm)) {
    if (all.has(m[1]) && !items.some((x) => x.id === m[1])) items.push({ id: m[1], kind: (m[2] || '').trim(), text: m[3].trim().slice(0, 600), done: doneSet.has(m[1]) });
  }
  const v = { total: all.size, done: done.length, doneIds: done.sort(), items };
  acCache.set(key, { sig, v });
  return v;
}
// 證據只留本機的專案（CC-141）：只有證據的切片沒有 commit，改看切片 JSON 回報過、判定不是 fail 的 AC；sig 是各檔 mtime，給快取鍵
async function sliceAcs(dir) {
  const ids = new Set(), sig = [];
  let names = [];
  try { names = (await fsp.readdir(dir)).filter((f) => /^S\w*\.json$/i.test(f)).sort(); } catch { return { ids, sig: '' }; }
  for (const f of names) {
    try {
      const p = path.join(dir, f);
      sig.push(`${f}:${(await fsp.stat(p)).mtimeMs}`);
      const j = JSON.parse(await fsp.readFile(p, 'utf8'));
      for (const a of Array.isArray(j?.acs) ? j.acs : []) if (typeof a?.id === 'string' && a.verdict !== 'fail') ids.add(a.id);
    } catch { /* 壞掉的切片 JSON 當作沒有 */ }
  }
  return { ids, sig: sig.join(',') };
}
function gitOut(dir, args) {
  return new Promise((resolve) => {
    execFile('git', ['-C', dir, ...args], { windowsHide: true, timeout: 10000, maxBuffer: 8 * 1024 * 1024 }, (err, so) => resolve(err ? '' : String(so)));
  });
}
