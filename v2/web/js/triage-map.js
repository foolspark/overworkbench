// 盤點（T-031）分類純函式：把一筆對話分成 進行中／等我／可關／不確定。
// S2：進行中／等我／不確定；S12：可關四條規則（a–d）、無 handoff、問句已結案、rowsOf 勾選規則。
import { hasOpenIssue, waitChip } from './sidebar-map.js';
import { ID_RE } from './issue-line.js';

// 編號本體取自共用 ID_RE（去掉 ^$），四種前後界各自保留
const ID_CORE = ID_RE.source.slice(1, -1);
export { ID_RE };

export const LIVE_UNKNOWN = 'live 未知，依輸出推測';
const ACTIVE = new Set(['busy', 'waiting']);

const itemsOf = (ctx) => { const i = ctx && ctx.issues; return Array.isArray(i) ? i : (i && i.items) || []; };

// 該對話分頁開著時的狀態：先 sessionStatus、再 live.status，都沒有才看 busy
// 回傳 { status, source }：source＝'session'｜'live'｜'busy'｜null（tabOpen=false）
function stateOf(conv) {
  if (!conv.tabOpen) return { status: null, source: null };
  if (conv.sessionStatus) return { status: conv.sessionStatus, source: 'session' };
  const ls = conv.live && conv.live.status;
  if (ls) return { status: ls, source: 'live' };
  return { status: conv.busy ? 'busy' : 'idle', source: 'busy' };
}

// stateTag：tabOpen=false 為 null，否則 sessionStatus → live.status → busy ? 'busy' : 'idle'
export function stateTagOf(conv) { return stateOf(conv).status; }

const mk = (conv, p) => ({
  id: conv.id, canArchive: conv.canArchive !== false, tabOpen: !!conv.tabOpen, category: p.category, rule: p.rule ?? null, reason: p.reason || '',
  checkable: !!p.checkable, defaultChecked: !!p.defaultChecked, stateTag: stateTagOf(conv),
  note: p.note || '', forAi: p.forAi ?? null,
});

// ctx：{ issues（items 陣列或 {items}）, conversations, now }
export function classify(conv, ctx = {}) {
  const suffix = stateOf(conv).source === 'busy' && !conv.sessionStatus && !(conv.live && conv.live.status)
    ? `（${LIVE_UNKNOWN}）` : '';
  // 1a：有 claude 行程正在用、但工作台沒開分頁
  if (conv.inSession && !conv.tabOpen) {
    return mk(conv, { category: '進行中', rule: '1a', reason: '有 claude 行程正在使用（可能在工作台外）', note: '工作台外使用中' });
  }
  if (conv.tabOpen) {
    const { status, source } = stateOf(conv);
    if (ACTIVE.has(status)) {
      const rule = source === 'session' ? '1b' : source === 'live' ? 'live' : 'busy';
      const reason = rule === 'busy' ? `分頁開著且近期有輸出（${LIVE_UNKNOWN}）` : `分頁開著，狀態 ${status}`;
      return mk(conv, { category: '進行中', rule, reason });
    }
  }
  const h = conv.handoff;
  if (h && h.ask) {
    const items = itemsOf(ctx);
    if (hasOpenIssue(h.issueIds, items)) {
      const open = (h.issueIds || []).filter((id) => items.some((it) => it.id === id && ['todo', 'doing', 'wait'].includes(it.status)));
      return mk(conv, { category: '等我', rule: 'ask', reason: `最後是問句，等${h.owner || '使用者'}回覆（未結案：${open.join('、')}）${suffix}` });
    }
  }
  const closable = closableOf(conv, ctx, suffix);
  if (closable) return closable;
  const allClosedAsk = !!(h && h.ask);
  const reason = (allClosedAsk ? '最後是問句，但關聯 issue 都已結案；' : '') + '不符合程式規則，交給 AI' + suffix;
  return mk(conv, { category: '不確定', rule: null, reason, forAi: h ? 'full' : 'brief' });
}

const DAY = 86400000;
const NOARCH = '此 agent 不支援歸檔';
const OPEN = new Set(['todo', 'doing', 'wait']);
export const ID_G = new RegExp(`(?<![A-Za-z0-9])${ID_CORE}(?![A-Za-z0-9])`, 'g');

// handoff（快照形狀 {next, owner, ask}）→ waitChip 讀的 step {owner, ask, text}；next 開頭的〔我／Claude／外部：x〕優先決定 owner
export function toStep(h) {
  let text = String((h && h.next) || ''), owner = '';
  const om = text.match(/^〔([^〕]*)〕\s*/);
  const raw = om ? om[1] : (h && h.owner) || '';
  if (om) text = text.slice(om[0].length);
  if (/^(me|我|使用者)$/i.test(raw)) owner = 'me';
  else if (/^claude$/i.test(raw)) owner = 'claude';
  else if (/^(ext|外部)/i.test(raw)) owner = 'ext';
  return { owner, ask: !!(h && h.ask), text };
}

// T-032 建議順序：等外部的排最後、順序欄標「—」，其餘從 1 編號（存檔與顯示共用）；owner 先 trim 再判，toStep 不改
export function orderRows(order) {
  const rows = (Array.isArray(order) ? order : []).map((item) => {
    const raw = String((item && item.owner) || '').trim();
    const ext = raw === 'ext' || raw === '外部' || raw.startsWith('外部') || toStep({ owner: raw }).owner === 'ext';
    const ownerLabel = ext ? '〔外部〕' : raw === '我' ? '〔我〕' : raw === 'Claude' ? '〔Claude〕' : raw;
    return { item, no: 0, ownerLabel, ext };
  });
  const sorted = [...rows.filter((r) => !r.ext), ...rows.filter((r) => r.ext)];
  let n = 0;
  for (const r of sorted) r.no = r.ext ? '—' : ++n;
  return sorted;
}

const dash = (v) => (v === undefined || v === null || v === '' ? '—' : String(v));

// 一列轉五格字串：順序、項目、目前狀態、下一步、擋住關係
export function orderCells(row) {
  const it = (row && row.item) || {};
  const blocks = Array.isArray(it.blocks) && it.blocks.length
    ? '擋住 ' + it.blocks.map((b) => `${b.id}${b.inferred === true ? '（推測）' : ''}`).join('、') : '—';
  return { no: String(row.no), title: dash(it.title), state: dash(it.state !== undefined && it.state !== null && it.state !== '' ? it.state : it.reason),
    next: `${row.ownerLabel}${dash(it.next)}`, blocks };
}

// 驗收方案（建議順序每項的 acceptance）：舊結果沒有這欄回 null；steps 只留非空字串
export function accOf(item) {
  const a = item && item.acceptance;
  if (!a || typeof a !== 'object') return null;
  const steps = (Array.isArray(a.steps) ? a.steps : []).map((s) => String(s || '').trim()).filter(Boolean);
  const pass = String(a.pass || '').trim();
  return steps.length || pass ? { steps, pass } : null;
}

// 這一列被誰擋住：等外部、快照裡 waits 指向的未結案待辦、其他列 blocks 指到它（該列還有未結案待辦）。
// open＝snapshot.issues.open；回 { blocked, by, why }，why 給按鈕 title
export function blockOf(row, order, open) {
  const it = (row && row.item) || {}, ids = new Set(it.issueIds || []);
  const openIds = new Set((open || []).map((i) => i.id));
  const by = new Set();
  for (const i of open || []) if (ids.has(i.id)) for (const w of i.waits || []) if (openIds.has(w) && !ids.has(w)) by.add(w);
  for (const o of Array.isArray(order) ? order : []) {
    if (!o || o === it || !(o.blocks || []).some((b) => ids.has(b.id))) continue;
    for (const id of o.issueIds || []) if (openIds.has(id) && !ids.has(id)) by.add(id);
  }
  const ext = !!(row && row.ext);
  const list = [...by];
  const why = [ext && '等外部', list.length && `被 ${list.join('、')} 擋住`].filter(Boolean).join('；');
  return { blocked: ext || list.length > 0, by: list, why };
}

// 建議順序一列 -> 交給 Claude 的指示（含驗收方案）；沒有有效待辦編號回 null
export function handPrompt(item) {
  const ids = ((item && item.issueIds) || []).map((x) => String(x).trim()).filter((x) => ID_RE.test(x));
  if (!ids.length) return null;
  const acc = accOf(item);
  return [
    `處理 ${ids.join('、')}：${item.title || ''}`,
    item.next && `下一步：${item.next}`,
    acc && acc.steps.length && ['驗收方案：', ...acc.steps.map((s, i) => `${i + 1}. ${s}`)].join('\n'),
    acc && acc.pass && `通過條件：${acc.pass}`,
  ].filter(Boolean).join('\n');
}

function closableOf(conv, ctx, suffix) {
  const h = conv.handoff, items = itemsOf(ctx), byId = new Map(items.map((it) => [it.id, it]));
  const ids = (h && h.issueIds) || [];
  const openIds = ids.filter((id) => byId.has(id) && OPEN.has(byId.get(id).status));
  const hit = (rule, why, extra) => {
    const ok = conv.canArchive !== false;
    return mk(conv, { category: '可關', rule, reason: `規則 ${rule}：${why}${extra || ''}${ok ? '' : '；' + NOARCH}${suffix}`,
      checkable: ok, defaultChecked: ok && !conv.tabOpen, note: ok ? '' : NOARCH });
  };
  const askNote = h && h.ask ? '；最後是問句，但關聯 issue 都已結案' : '';
  // (a) 關聯 issue 全部已結案
  if (ids.length && ids.every((id) => byId.has(id) && !OPEN.has(byId.get(id).status))) return hit('a', '關聯 issue 全部已結案', askNote);
  // (b) 成果已轉進待辦，或 waitChip 判可收尾
  if (h) {
    const nid = [...new Set((String(h.next || '').match(ID_G) || []).map((x) => x.toUpperCase()))];
    const found = nid.length && nid.every((id) => byId.has(id));
    if (found && nid.filter((id) => OPEN.has(byId.get(id).status)).every((id) => String(byId.get(id).next || '') !== '')) return hit('b', `下一步已轉進待辦（${nid.join('、')}）`);
    const chip = waitChip(toStep(h));
    if (chip && chip.cls === 'wrap') return hit('b', '下一步是開新對話處理，可收尾');
  }
  // (c) 未結案 issue 全被較新的對話接手
  if (openIds.length) {
    const t = Date.parse(conv.activeAt), recvs = [];
    const newer = (ctx.conversations || []).filter((o) => o.id !== conv.id && Date.parse(o.activeAt) > t && o.handoff);
    for (const id of openIds) { const o = newer.find((x) => (x.handoff.issueIds || []).includes(id)); if (!o) break; recvs.push(o.id); }
    if (recvs.length === openIds.length) return hit('c', `未結案 issue 已由較新的對話接手（${[...new Set(recvs)].join('、')}）`);
  }
  // (d) 超過 7 天沒動且沒有未結案的關聯 issue（沒有 handoff 的對話同此）
  const age = (ctx.now ?? Date.now()) - Date.parse(conv.activeAt);
  if (!openIds.length && age > 7 * DAY) return hit('d', '超過 7 天沒動且沒有未結案的關聯 issue');
  return null;
}

// 盤點表的列：勾選規則在這裡決定。verdicts＝ai.verdicts（[{id, category, reason}]），沒有結果時為空
// gone：這次面板裡已歸檔成功的 id，從表格拿掉（CC-111，推翻 T-031 GAP-3 A）
export function rowsOf(classified, verdicts = [], gone = null) {
  const vm = new Map((verdicts || []).map((v) => [v.id, v]));
  return (classified || []).filter((c) => !(gone && gone.has(c.id))).map((c) => {
    const v = vm.get(c.id);
    let checkable = false, defaultChecked = false, reason = c.reason, note = c.note || '';
    if (c.canArchive === false) { note = note || NOARCH; }
    else if (c.rule === '1a') { /* 工作台外使用中，AI 判定也解不開 */ }
    else if (c.category === '可關') { checkable = true; defaultChecked = !c.tabOpen; }
    else if (c.category === '進行中' && c.tabOpen && ACTIVE.has(c.stateTag)) checkable = true;
    else if (c.category === '不確定' && v && v.category === '可關') { checkable = true; reason = `${c.reason}；AI 判定：${v.reason || '可關'}`; }
    return { id: c.id, category: c.category, reason, checkable, defaultChecked, stateTag: c.stateTag, note };
  });
}

// ---- S6：和前幾份比較 ----
export const NO_PREV_ORDER_TEXT = '上次沒有建議順序';
export const TICKET_RE = new RegExp(`(?<![A-Za-z0-9])${ID_CORE}(?![0-9])`, 'g'); // issues.js ID_RE 的非錨定版（拆主旨用）

// prevList：[{file, result}] 從新到舊、不含 current；current：{snapshot}。結案判定只讀 current.snapshot.issues
export function compareLast(prevList, current) {
  const snap = (current && current.snapshot) || {};
  const prevs = Array.isArray(prevList) ? prevList : [];
  const nowIds = new Set((snap.conversations || []).map((c) => c.id));
  const stillOpen = ((prevs[0] && prevs[0].result && prevs[0].result.classified) || [])
    .filter((c) => c.category === '可關' && nowIds.has(c.id)).map((c) => c.id);
  const aiOf = (p) => { const { ai } = (p && p.result) || {}; return ai; };
  const P = prevs.find((p) => { const ai = aiOf(p); return ai && ai.status === 'ok'
    && Array.isArray(ai.order) && ai.order[0] && Array.isArray(ai.order[0].issueIds); });
  if (!P) return { stillOpen, top: { none: true } };
  const issueIds = P.result.ai.order[0].issueIds;
  const closed = new Set(((snap.issues && snap.issues.closed) || []).map((i) => String(i.id).toUpperCase()));
  const pending = issueIds.filter((id) => !closed.has(String(id).toUpperCase()));
  let state = '做了';
  if (pending.length) {
    const want = new Set(pending.map((id) => String(id).toUpperCase()));
    const pAt = Date.parse(P.result.at);
    const convHit = (snap.conversations || []).some((c) => Date.parse(c.activeAt) > pAt
      && ((c.handoff && c.handoff.issueIds) || []).some((id) => want.has(String(id).toUpperCase())));
    const old = new Set(((P.result.snapshot && P.result.snapshot.git && P.result.snapshot.git.subjects) || []));
    const gitHit = ((snap.git && snap.git.subjects) || []).some((s) => !old.has(s)
      && (String(s).match(TICKET_RE) || []).some((id) => want.has(id.toUpperCase())));
    state = convHit || gitHit ? '進行中' : '沒動';
  }
  return { stillOpen, top: { file: P.file, issueIds, state } };
}

// ---- T-031 S8：批次歸檔與不一致修正文字 ----

// post(id, opt?) 回 api.post 形狀；開著分頁＝{conflict:true, live:true}。確認框只問開著的，只有勾選的才帶 force
// 刪除（CC-112）走同一個流程，post 換成刪除 API、failMsg 換成「刪除失敗」
export async function runArchiveBatch(rows, { post, confirmOpen, reload, failMsg = '歸檔失敗' }) {
  const ok = [], skipped = [], failed = [], open = [];
  for (const row of rows) {
    const r = (await post(row.id)) || {};
    if (r.ok) ok.push(row.id);
    else if (r.live && (r.conflict || r.status === 409)) open.push({ id: row.id, title: row.title, stateTag: row.stateTag });
    else failed.push({ id: row.id, error: r.error || failMsg });
  }
  if (open.length) {
    const picked = new Set((await confirmOpen(open)) || []);
    for (const o of open) {
      if (!picked.has(o.id)) { skipped.push(o.id); continue; }
      const r = (await post(o.id, { force: true })) || {};
      if (r.ok) ok.push(o.id); else failed.push({ id: o.id, error: r.error || failMsg });
    }
  }
  if (reload) await reload();
  return { ok, skipped, failed };
}

// 不一致項目 -> 交給 Claude 的修正指示；沒有有效待辦編號回 null（面板不顯示按鈕）
export function fixPrompt(item) {
  const id = item && typeof item.issueId === 'string' ? item.issueId.trim() : '';
  if (!ID_RE.test(id)) return null;
  return [
    `請照 ISSUES.md 的規則，修改待辦 ${id} 那一行，讓它和實際狀態一致。`,
    `不一致的地方：${item.desc || ''}`,
    `依據：${item.evidence || ''}`,
    '只改這一行，改前先重讀最新的 ISSUES.md；已結案的行依規則搬到 ISSUES-archive.md，不要動其他行。',
  ].join('\n');
}
