// v2/core/spec/report/report.js — spec 開發報告 <編號>_報告.html 由程式組出（CC-95 ①）。
// 開發子代理每個切片只寫 docs/specs/<編號>_evidence/slices/S<n>.json（收尾另寫 final.json），跑 report-cli.js 組 html，不手寫 html。
// 資料來源：spec 執行紀錄的 steps.spec.out（AC、切片、基準線）＋切片 JSON＋ISSUES.md 那一行的待確認＋git log 的 [<編號> AC…] commit。
// 卡片外層帶 data-ac／data-verdict／data-q（handoff 插件 spec-report-guard.cjs 讀），證據用相對路徑（<編號>_evidence/…）引用。
// 用量表（usage.js 的 cc-usage 標記）重組時原樣保留。純函式 buildReport 不碰檔案，讀檔在 loadSlices／writeReport。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { MARK_START, MARK_END } from './usage.js';
import { parseIssues, readAllText } from '../../issues.js';
import { readTheme } from './report-theme.js';

export const SLICE_DIR = 'slices';
export const VERDICTS = { pass: '符合', fail: '不符合', wait: '待實測', na: '不適用', todo: '開發中' };
const MODES = { auto: '自動測試', manual: '實機人工' };
const GROUPS = { user: '使用者看得到的改變', internal: '內部與營運', gate: '實測、閘門與發版' };
const STATUS = { done: '完成', partial: '做了一部分', blocked: '卡住' };
// 更新公告（final.json 的 brief）：條目分類照這個順序排，超過 BRIEF_MAX 條就不像公告了
const BRIEF_TAGS = ['新功能', '改進', '修正', '底層'];
const BRIEF_CLS = { 新功能: 'b-new', 改進: 'b-imp', 修正: 'b-fix', 底層: 'b-base' }; // 範本裡各一種底色
const BRIEF_MAX = 6;
const IMG_RE = /\.(jpe?g|png|webp|gif)$/i;
const AC_RE = /AC\d+\.\d+/;

export const sliceDir = (specsDir, id) => path.join(specsDir, `${id}_evidence`, SLICE_DIR);
const list = (v) => (Array.isArray(v) ? v : []);
// 證據欄：子代理常把陣列寫成「a.jpg、b.txt」字串，照逗號／頓號拆開，不默默丟掉（T-031 S9、S10 漏圖）
const evList = (v) => (typeof v === 'string' ? v.split(/[,，、]/).map((s) => s.trim()).filter(Boolean) : list(v));
const str = (v) => (v === undefined || v === null ? '' : String(v));
const esc = (s) => str(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 一句白話的上色：{v:數值或輸出}、{e:畫面元素}、{k:關鍵條件}、`code`；先跳脫再轉
const HL = { v: 'hl-n', e: 'hl-u', k: 'hl-c' };
const rich = (s) => esc(s).replace(/\{([vek]):([^{}]*)\}/g, (_, k, t) => `<span class="${HL[k]}">${t}</span>`).replace(/`([^`]+)`/g, '<code>$1</code>');
const multi = (s) => rich(s).replace(/\r?\n/g, '<br>');
// brief.items 可寫 { tag, text } 或純字串（沒有分類）；依 BRIEF_TAGS 排序，同類保持原順序；why／result／next 可寫一句或幾句的陣列
const sentences = (v) => (Array.isArray(v) ? v : [v]).map(str).filter(Boolean);
const briefOf = (final) => {
  const b = final?.brief || {};
  const items = list(b.items).map((x) => (typeof x === 'string' ? { tag: '', text: x } : { tag: str(x?.tag), text: str(x?.text) })).filter((x) => x.text);
  const rank = (t) => { const i = BRIEF_TAGS.indexOf(t); return i < 0 ? BRIEF_TAGS.length : i; };
  return { headline: str(b.headline), why: sentences(b.why), result: sentences(b.result), next: sentences(b.next), items: items.map((x, i) => ({ ...x, i })).sort((x, y) => rank(x.tag) - rank(y.tag) || x.i - y.i) };
};
// 切片排序：S2 < S10、S4 < S4a < S4b
const sliceKey = (s) => { const m = str(s).match(/^S(\d+)(.*)$/i); return m ? [Number(m[1]), m[2]] : [1e9, str(s)]; };
const bySlice = (a, b) => { const x = sliceKey(a), y = sliceKey(b); return x[0] - y[0] || x[1].localeCompare(y[1]); };
const acKey = (a) => (str(a).match(/\d+/g) || []).map(Number);
const byAc = (a, b) => { const x = acKey(a), y = acKey(b); return (x[0] - y[0]) || (x[1] - y[1]) || str(a).localeCompare(str(b)); };
// 子切片（S4a、S4c）歸到計畫裡的 S4
const parentOf = (sid, planIds) => (planIds.includes(sid) ? sid : planIds.find((p) => new RegExp(`^${p}[a-z]$`, 'i').test(sid)) || sid);

/** 讀 slices 資料夾：{ slices: [{ file, data }], final, verify, errors }；壞掉的 JSON 記進 errors、不擋其他片；verify.json 是收尾驗收子代理的結果（CC-97），不算切片 */
export function loadSlices(specsDir, id) {
  const dir = sliceDir(specsDir, id), out = { slices: [], final: null, verify: null, errors: [] };
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.json')); } catch { return out; }
  for (const f of names.sort((a, b) => bySlice(a.replace(/\.json$/i, ''), b.replace(/\.json$/i, '')))) {
    let data;
    try { data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8').replace(/^﻿/, '')); } catch (e) { out.errors.push(`${f} 不是合法的 JSON：${e.message}`); continue; }
    if (/^final\.json$/i.test(f)) out.final = data; else if (/^verify\.json$/i.test(f)) out.verify = data; else out.slices.push({ file: f, data });
  }
  return out;
}

/**
 * 組報告。plan＝spec 紀錄的 steps.spec.out（可為 null，改用切片 JSON 推 AC 與切片）；asks＝ISSUES.md 那一行的待確認（core/issues.js 的 asks）；
 * commits＝{ AC: [短 hash] }；exists(rel)＝證據檔在不在（rel 相對 docs/specs）。回 { html, problems, stats }。
 */
export function buildReport({ id, plan = null, slices = [], final = null, verify = null, compare = null, asks = [], commits = {}, exists = () => true, usage = '', errors = [] }) {
  const problems = [...errors];
  const planSlices = list(plan?.slices).map((s) => ({ id: str(s.id), title: str(s.title), acs: list(s.acs).map(str), blockedBy: list(s.blockedBy).map(str) }));
  const planIds = planSlices.map((s) => s.id);
  const acDef = new Map(list(plan?.acceptance).map((a) => [str(a.id), a]));
  const evRel = (p) => { const s = str(p).trim().replace(/\\/g, '/').replace(/^(\.\/)?(docs\/specs\/)?/, ''); return s.startsWith(`${id}_evidence/`) ? s : `${id}_evidence/${s}`; };

  // 切片 JSON → 每條 AC 的開發結果（同一條 AC 後面的切片蓋前面的）
  const dev = new Map(), sliceInfo = new Map(), decisions = [], repairs = [], baseline = [], handoffs = [], temp = [], models = [];
  for (const { file, data } of slices) {
    const sid = str(data?.slice) || file.replace(/\.json$/i, '');
    const parent = parentOf(sid, planIds);
    const prev = sliceInfo.get(parent) || { ids: [], status: [], title: '', group: '', summary: '' };
    prev.ids.push(sid); prev.status.push(str(data.status) || 'done');
    prev.title ||= str(data.title); prev.group ||= str(data.group); prev.summary ||= str(data.summary);
    sliceInfo.set(parent, prev);
    if (data.model) models.push({ slice: sid, text: str(data.model) });
    for (const a of list(data.acs)) {
      const ac = str(a?.id);
      if (!AC_RE.test(ac)) { problems.push(`${file}：acs 裡有一筆沒有合法的 id（要像 AC1.2）`); continue; }
      if (acDef.size && !acDef.has(ac)) problems.push(`${file}：${ac} 不在 spec 的驗收條件裡`);
      if (!VERDICTS[a.verdict] || a.verdict === 'todo') problems.push(`${file}：${ac} 的 verdict 要是 pass／fail／wait／na`);
      if (dev.has(ac) && dev.get(ac).slice !== sid) problems.push(`${file}：${ac} 也寫在 ${dev.get(ac).slice}，以 ${sid} 為準`);
      dev.set(ac, { ...a, slice: sid, parent });
    }
    for (const d of list(data.decisions)) decisions.push({ slice: sid, ...d });
    for (const r of list(data.selfRepairs)) repairs.push({ slice: sid, ...r });
    for (const b of list(data.baseline)) baseline.push({ slice: sid, ...b });
    if (data.handoff) handoffs.push({ slice: sid, ...data.handoff });
    for (const t of list(data.tempFiles)) temp.push({ slice: sid, text: str(t) });
  }
  for (const t of list(final?.tempFiles)) temp.push({ slice: '收尾', text: str(t) });
  if (final?.fullTest?.log) {
    final = { ...final, fullTest: { ...final.fullTest, log: evRel(final.fullTest.log) } };
    if (!exists(final.fullTest.log)) problems.push(`final.json：完整測試輸出檔不存在 ${final.fullTest.log}`);
  }
  if (final) {
    final = { ...final, evidence: evList(final.evidence).map(evRel) };
    for (const f of final.evidence) if (!exists(f)) problems.push(`final.json：證據檔不存在 ${f}`);
  }

  // 收尾驗收（CC-97）：每筆違反項至少要有 clause（約束編號）和 what
  const violations = verify ? list(verify.violations).map((v, i) => {
    if (!str(v?.clause) || !str(v?.what)) problems.push(`verify.json：第 ${i + 1} 筆違反項缺 clause 或 what`);
    return { clause: str(v?.clause) || '?', file: str(v?.file), line: str(v?.line), what: str(v?.what), why: str(v?.why), confidence: str(v?.confidence) || 'high' };
  }) : null;

  // 切片清單：計畫為主，計畫沒有的（沒有 plan 時）由 JSON 補
  const sliceList = planSlices.length ? planSlices.map((s) => ({ ...s })) : [];
  for (const [sid, info] of sliceInfo) if (!sliceList.some((s) => s.id === sid)) sliceList.push({ id: sid, title: info.title, acs: [], blockedBy: [] });
  sliceList.sort((a, b) => bySlice(a.id, b.id));
  const sliceOfAc = new Map();
  for (const s of sliceList) for (const a of s.acs) sliceOfAc.set(a, s.id);
  for (const [ac, d] of dev) if (!sliceOfAc.has(ac)) { sliceOfAc.set(ac, d.parent); sliceList.find((s) => s.id === d.parent)?.acs.push(ac); }
  const allAcs = [...new Set([...acDef.keys(), ...dev.keys()])].sort(byAc);
  for (const ac of allAcs) if (!sliceOfAc.has(ac)) { sliceOfAc.set(ac, '—'); }
  if (allAcs.some((a) => sliceOfAc.get(a) === '—')) sliceList.push({ id: '—', title: '沒有排進切片', acs: allAcs.filter((a) => sliceOfAc.get(a) === '—'), blockedBy: [] });

  // 待確認：題號＝第幾題；對到的 AC 取題目文字裡第一個 AC 編號
  const decOfQ = new Map(decisions.filter((d) => d.q !== undefined && d.q !== null && d.q !== '').map((d) => [Number(d.q), d]));
  const qs = list(asks).map((q, i) => {
    const text = str(q.text), dec = decOfQ.get(i + 1), ac = (dec?.ac && AC_RE.test(dec.ac) ? str(dec.ac) : '') || (text.match(AC_RE) || [''])[0];
    const gap = /^GAP-\d+/.test(text);
    const state = q.answer ? 'done' : q.settled ? 'settled' : 'open';
    return { n: i + 1, text, ac, slice: ac ? sliceOfAc.get(ac) || '' : '', gap, state, answer: str(q.answer), def: str(q.def) };
  });
  const qOfAc = new Map();
  for (const q of qs) if (q.ac && !q.gap && !qOfAc.has(q.ac)) qOfAc.set(q.ac, q.n);

  // 每條 AC 的卡片資料
  const cards = allAcs.map((ac) => {
    const d = dev.get(ac), def = acDef.get(ac) || {};
    const evidence = evList(d?.evidence).map(evRel);
    for (const k of ['red', 'green', 'guard']) if (d?.[k]) evidence.push(evRel(d[k]));
    const files = [...new Set(evidence)];
    const missing = files.filter((f) => !exists(f));
    for (const f of missing) problems.push(`${ac}：證據檔不存在 ${f}`);
    const imgs = files.filter((f) => IMG_RE.test(f) && !missing.includes(f));
    let verdict = d ? (VERDICTS[d.verdict] ? d.verdict : 'wait') : 'todo';
    const mode = d?.mode === 'auto' ? 'auto' : d?.mode === 'manual' ? 'manual' : (def.kind === '原型確認' ? 'manual' : 'auto');
    const noImg = !!d && mode === 'manual' && !imgs.length;
    if (noImg && verdict === 'pass') { verdict = 'wait'; problems.push(`${ac}：不是靠自動測試驗證，判定符合就要有證據圖片（jpg／png／webp）`); }
    const q = d?.q ?? qOfAc.get(ac);
    return {
      ac, verdict, mode, noImg, q: q === undefined || q === null || q === '' ? '' : str(q), slice: d?.slice || sliceOfAc.get(ac), parent: sliceOfAc.get(ac),
      kind: str(def.kind), plain: str(d?.plain) || str(def.then), given: str(def.given), when: str(def.when), then: str(def.then),
      tests: list(d?.tests).map(str).concat(def.test && !list(d?.tests).length ? [str(def.test)] : []), files, imgs, missing,
      guard: d?.guard ? evRel(d.guard) : '', guardReason: d?.guard ? str(d.guardReason).trim() : '',
      red: d?.red ? evRel(d.red) : '', green: d?.green ? evRel(d.green) : '', detail: str(d?.detail), waitFor: str(d?.waitFor), commits: list(commits[ac]),
    };
  });

  const count = (v) => cards.filter((c) => c.verdict === v).length;
  const stats = { total: cards.length, pass: count('pass'), fail: count('fail'), wait: count('wait'), na: count('na'), todo: count('todo'), decisions: decisions.length, repairs: repairs.length, problems: problems.length };
  const sliceStat = (s) => {
    const cs = cards.filter((c) => c.parent === s.id), info = sliceInfo.get(s.id);
    if (!info) return cs.length ? '未開始' : '—';
    if (info.status.includes('blocked')) return STATUS.blocked;
    if (info.status.includes('partial') || cs.some((c) => c.verdict === 'todo')) return STATUS.partial;
    return STATUS.done;
  };
  // 收尾的完整測試比對基準線（CC-120，baseline-cli --compare 寫的 fulltest-compare.json）
  const cmp = compare ? { added: list(compare.added).map(str), existing: list(compare.existing).map(str), fixed: list(compare.fixed).map(str), head: compare.baseline ? str(compare.baseline.head) || '?' : null, log: compare.log ? evRel(compare.log) : '' } : null;
  const html = render({ id, plan, sliceList, sliceInfo, sliceStat, cards, qs, stats, decisions, repairs, baseline, handoffs, temp, models, final, verify, violations, cmp, usage, problems });
  // 報告只提醒（結束碼照舊），擋在 commit-cli 的切片完成那筆（CC-132）：自選做法沒寫成缺口題，使用者看不到要不要改（T-029 回顧）
  const blank = (x) => x === undefined || x === null || x === '';
  const notes = decisions.filter((d) => blank(d.q) && blank(d.gap)).map((d) => `${d.slice}：決策「${str(d.text).slice(0, 40)}」沒有對應缺口題（q／gap 都空），commit-cli --part docs 會擋；spec 沒寫、使用者可能想改的做法要用 ask-cli 加 GAP 題，純實作細節移到 handoff.notes`);
  if (final) {
    const b = briefOf(final);
    if (!b.headline || !b.items.length) notes.push('final.json 沒有 brief（headline＋items），報告不會有「成果摘要」分頁');
    else if (!b.why.length) notes.push('final.json 的 brief 沒有 why，「成果摘要」分頁看不到這份 spec 為什麼要做');
    else if (!b.result.length) notes.push('final.json 的 brief 沒有 result，「成果摘要」分頁看不到這次的結果');
    else if (b.items.length > BRIEF_MAX) notes.push(`final.json 的 brief.items 有 ${b.items.length} 條，超過 ${BRIEF_MAX} 條，同類合併成一條`);
  }
  return { html, problems, stats, notes };
}

// ── html ─────────────────────────────────────────────────────────────
// 版面照使用者定案的報告（12-11 逐輪確認）：樣式與互動 JS 在 report-theme/（report-theme-cli.js 從定案稿抽出），這裡只組結構。
// 改這裡的 class 或 id 前先跑 node v2/core/spec/report-theme-cli.js --check；範本用到的元素少一個，樣式或互動就會壞。
// 卡片判定的 class：v-pass 符合、v-fail 不符合、v-manual 待實測、v-na 不適用、v-todo 開發中（範本 JS 從卡片的 v-* 重算側欄、色塊與數字）
const CLS = { pass: 'pass', fail: 'fail', wait: 'manual', na: 'na', todo: 'todo' };
const acLink = (a) => `<a href="#ac=${esc(a)}">${esc(a)}</a>`;
const evLink = (f) => `<a href="${esc(encodeURI(f))}" target="_blank">${esc(f)}</a>`;
const table = (head, rows, empty = '無') => (rows.length ? `<table><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>` : `<p class="ev">${esc(empty)}</p>`);
const ul = (items, empty = '無', tag = 'ul') => (items.length ? `<${tag}>${items.map((x) => `<li>${x}</li>`).join('')}</${tag}>` : `<p class="ev">${esc(empty)}</p>`);
const box = (title, body, extra = '') => `<section class="box"${extra}><h2>${title}</h2>${body}</section>`;

function card(c, s) {
  const cls = CLS[c.verdict], sl = `${esc(c.slice)}${s?.title ? ' ' + esc(s.title) : ''}`;
  const hd = `<span class="id">${esc(c.ac)}</span>${c.q ? `<span class="qn">第 ${esc(c.q)} 題</span>` : ''}`
    + `<span class="tag ${c.mode === 'auto' ? 'k-auto' : 'k-man'}">${c.mode === 'auto' ? '自動測試' : '實機／人工'}</span>`
    + `${c.kind ? `<span class="tag">${esc(c.kind)}</span>` : ''}${c.guard ? `<span class="tag">守護型${c.guardReason ? `：${esc(c.guardReason)}` : ''}</span>` : ''}<span class="tag" title="切片 ${esc(c.slice)}">${sl}</span>`
    + `${c.noImg ? '<span class="tag noimg">缺證據圖</span>' : ''}<span class="vd ${cls}">${VERDICTS[c.verdict]}</span>`;
  const steps = [
    c.given ? `前提：${rich(c.given)}` : '', c.when ? `動作：${rich(c.when)}` : '', c.then ? `預期：${rich(c.then)}` : '',
    c.tests.length ? `測試：${c.tests.map(esc).join('、')}` : '', c.waitFor ? `要人做的事：${rich(c.waitFor)}` : '',
  ].filter(Boolean).join('\n');
  const paths = [
    ...c.files.filter((f) => !c.imgs.includes(f)).map((f) => (c.missing.includes(f) ? `<span class="broken">找不到 ${esc(f)}</span>` : evLink(f))),
    c.red ? `紅燈：${evLink(c.red)}` : '', c.green ? `綠燈：${evLink(c.green)}` : '',
    c.commits.length ? `commit：${c.commits.map((h) => `<code>${esc(h)}</code>`).join('、')}` : '',
  ].filter(Boolean).join('<br>');
  const left = `<div class="hd">${hd}</div>\n<div class="plain">${rich(c.plain)}</div>`
    + (steps ? `\n<details><summary>驗證步驟與預期</summary><pre>${steps}</pre></details>` : '')
    + (paths ? `\n<details><summary>證據路徑</summary><div class="ev">${paths}</div></details>` : '');
  // 右欄沒東西時要完全空（範本用 .r:empty 收起）
  const right = c.imgs.map((f) => `<img class="thumb" loading="lazy" src="${esc(encodeURI(f))}" alt="${esc(f.split('/').pop())}" onclick="zoom(this.src)"><div class="ev">${esc(f)}</div>`).join('')
    + (c.noImg ? '<div class="noimgbox">缺證據圖：不是靠自動測試驗證的 AC 要附證據圖片</div>' : '')
    + (c.detail ? `<div class="ev">${multi(c.detail)}</div>` : '');
  const compact = c.mode === 'auto' && !c.imgs.length && !c.detail;
  return `<div class="card ac v-${cls}${compact ? ' compact' : ''}" id="${esc(c.ac)}" data-ac="${esc(c.ac)}" data-verdict="${c.verdict === 'todo' ? 'wait' : c.verdict}"${c.q ? ` data-q="${esc(c.q)}"` : ''} data-slice="${esc(c.parent)}" data-kind="${c.mode}" data-type="${esc(c.kind)}"><div class="l">${left}</div><div class="r">${right}</div></div>`;
}

function render(m) {
  const { id, plan, sliceList, sliceInfo, sliceStat, cards, qs, stats, decisions, repairs, baseline, handoffs, temp, models, final, verify, violations, cmp, usage, problems } = m;
  const theme = readTheme(); // 每次組報告時讀（改了範本不用重開 App）；讀不到就丟錯，不產出沒有樣式的報告
  const vLoc = (v) => (v.file ? `<code>${esc(v.file)}${v.line ? `:${esc(v.line)}` : ''}</code>` : '');
  const title = `${id} 報告：${str(plan?.title) || '開發報告'}`;
  const sliceById = new Map(sliceList.map((s) => [s.id, s]));
  const cardsOf = (s) => cards.filter((c) => c.parent === s.id);
  const commitsOf = (s) => [...new Set(cardsOf(s).flatMap((c) => c.commits))];
  const devDone = sliceList.length && sliceList.every((s) => sliceStat(s) === STATUS.done || sliceStat(s) === '—');
  const openQ = qs.filter((q) => q.state === 'open' && !q.gap && !q.ac);
  const humanSteps = list(final?.humanSteps);
  const cnt = (k, n) => `<span data-cnt="${k}">${n}</span>`;
  const firstQ = qs.find((q) => q.ac && !q.gap);
  const glos = `<div class="glos"><b>三種編號怎麼對：</b><span class="g-s">S 切片</span>＝一包開發工作（共 ${sliceList.length} 個）<span class="arr">→</span>每個切片底下有多條<span class="g-ac">AC 驗收條件</span>（共 ${stats.total} 條）<span class="arr">→</span>其中要你實測或拍板的，在 ISSUES.md 編成<span class="g-q">第 N 題</span>（共 ${qs.length} 題）。${firstQ ? `例：<a href="#ac=${esc(firstQ.ac)}">第 ${firstQ.n} 題＝${esc(firstQ.ac)}，屬 ${esc(firstQ.slice || '—')}</a>。` : ''}完整對照見「實測題對照」分頁。</div>`;

  // ── 總覽 ──
  const st = (cls, text, attr = '') => `<span class="st${cls ? ' ' + cls : ''}"${attr}>${text}</span>`;
  const headline = [
    devDone ? st('ok', '✔ 程式全部完成') : st('wait', `開發中：還有 ${stats.todo} 條沒有結果`),
    st('', '', ' id="st-pend"'),
    humanSteps.length ? st('user', `剩 ${humanSteps.length} 件由你執行`) : '',
    stats.fail ? st('bad', `不符合 ${stats.fail} 條`) : st('ok', '沒有擋住發版的已知問題'),
    violations ? (violations.length ? st('bad', `違反約束 ${violations.length} 件`) : st('ok', '沒有違反約束')) : '',
    problems.length ? st('bad', `報告資料有 ${problems.length} 個問題`) : '',
  ].join('');
  const conclusion = str(final?.conclusion) || (devDone ? '程式都已開發完成。' : '還在開發中。');
  const lead = `${rich(conclusion)} ${stats.total} 條驗收條件：<b class="c-ok">已結案 ${cnt('closed', stats.pass + stats.na)}</b>（符合 ${cnt('pass', stats.pass)}，不適用 <span class="c-na">${cnt('na', stats.na)}</span>）、<b class="c-wait">待實測 ${cnt('manual', stats.wait)}</b>、<b class="c-fail">不符合 ${cnt('fail', stats.fail)}</b>${stats.todo ? `、開發中 ${cnt('todo', stats.todo)}` : ''}。`;
  const autoN = cards.filter((c) => c.mode === 'auto' && c.verdict === 'pass').length, manN = cards.filter((c) => c.mode === 'manual' && c.verdict === 'pass').length;
  const done = [`自動測試 <b class="c-ok" data-cnt="auto-pass">${autoN}</b> 條通過`, `實機／人工 <b class="c-ok" data-cnt="manual-pass">${manN}</b> 條通過`, ...list(final?.done).map(rich)];
  const notDone = [
    ...cards.filter((c) => c.verdict === 'wait' || c.verdict === 'fail').map((c) => `<b>${esc(c.ac)}</b> ${VERDICTS[c.verdict]}${c.waitFor ? `：${rich(c.waitFor)}` : ''}<a href="#ac=${esc(c.ac)}">看卡片 →</a>`),
    ...(stats.todo ? [`${stats.todo} 條還在開發中<a href="#verdict=todo">看清單 →</a>`] : []),
    ...openQ.map((q) => `第 ${q.n} 題待回覆<a href="#tab=todo">看題目 →</a>`),
    ...humanSteps.map((h) => `${rich(h)} <span class="c-user">只能由你執行</span><a href="#tab=todo">看步驟 →</a>`),
    ...list(final?.notDone).map(rich),
  ];
  const watch = [...list(final?.watch).map(rich), ...list(violations).map((v) => `<span class="broken">${esc(v.clause)} 違反：${rich(v.what)}</span> ${vLoc(v)}`), ...problems.map((p) => `<span class="broken">${esc(p)}</span>`)];
  const conclBox = `<div class="box concl"><h2>結論</h2><div class="headline">${headline}</div><p class="lead">${lead}</p>
<div class="c3"><div class="cc ok"><h3>已完成</h3>${ul(done)}</div><div class="cc wait"><h3>還沒結束</h3>${ul(notDone, '沒有', 'ol')}</div><div class="cc note"><h3>要留意</h3>${ul(watch, '沒有')}</div></div></div>`;
  const groups = Object.entries(GROUPS).map(([g, label]) => {
    const items = sliceList.filter((s) => (sliceInfo.get(s.id)?.group || 'internal') === g && sliceInfo.get(s.id)?.summary);
    return items.length ? `<div><h3>${label}</h3><ul class="dev">${items.map((s) => `<li data-sl="${esc(s.id)}"><span class="dot"></span><span class="dv">${rich(sliceInfo.get(s.id).summary)}</span><a class="sref" href="#slice=${esc(s.id)}">${esc(s.id)}</a><span class="dst"></span></li>`).join('')}</ul></div>` : '';
  }).join('');
  const devBox = groups ? `<div class="box"><h2>這次 spec 的開發項目</h2><p class="ev">點右側切片編號可只看該切片的驗收條件；狀態依驗收條件即時計算。</p><div class="devg">${groups}</div></div>` : '';
  const order = ['pass', 'na', 'wait', 'fail', 'todo'];
  const prog = order.map((v) => (stats[v] ? `<span class="seg d-${CLS[v]}" style="flex:${stats[v]}" title="${VERDICTS[v]} ${stats[v]}"></span>` : '')).join('');
  const pills = [
    `已結案 <b data-cnt="closed">${stats.pass + stats.na}</b> / ${stats.total}（符合 ${cnt('pass', stats.pass)}＋不適用 ${cnt('na', stats.na)}）`,
    `待實測 <b data-cnt="manual">${stats.wait}</b>`, `不符合 <b data-cnt="fail">${stats.fail}</b>`, ...(stats.todo ? [`開發中 <b data-cnt="todo">${stats.todo}</b>`] : []),
    `自動套用的決策 <b>${stats.decisions}</b>`, `自行修復 <b>${stats.repairs}</b> 次`, `worktree：${esc(str(final?.worktree) || '無')}`, `重疊檢查：${esc(str(final?.overlap) || '—')}`,
  ].map((p) => `<span class="pill">${p}</span>`).join('');
  const legend = `判定：${['pass', 'wait', 'na', 'fail', 'todo'].map((v) => `<span style="color:var(--${{ pass: 'pass', wait: 'manual', na: 'blocked', fail: 'fail', todo: 'link' }[v]})">● ${VERDICTS[v]} ${stats[v]}</span>`).join('　')}｜色彩：<span class="hl-n">數值／輸出</span>　<span class="hl-u">畫面元素</span>　<span class="hl-c">關鍵條件</span>`;
  const progBox = `<div class="box"><h2>驗收條件進度</h2><div class="pills">${pills}</div><div class="prog">${prog}</div><div class="legend">${legend}</div></div>`;
  const tiles = sliceList.map((s) => {
    const cs = cardsOf(s), warn = cs.some((c) => c.verdict === 'wait' || c.verdict === 'fail');
    return `<a class="tile${warn ? ' warn' : ''}" href="#slice=${esc(s.id)}"><div class="tt"><b>${esc(s.id)}</b><span>${cs.length} 條</span></div><div class="tn">${esc(s.title)}</div><div class="bar">${cs.map((c) => `<i class="d-${CLS[c.verdict]}" title="${esc(c.ac)} ${VERDICTS[c.verdict]}"></i>`).join('')}</div><div class="ts">${esc(sliceStat(s))}</div></a>`;
  }).join('');
  const tileBox = `<div class="box"><h2>切片一覽（點擊只看該切片；橘邊＝有待實測或不符合）</h2><div class="grid">${tiles}</div></div>`;
  const ft = final?.fullTest;
  const imgs = list(final?.evidence).filter((f) => IMG_RE.test(f));
  const testBody = imgs.map((f) => `<a href="${esc(encodeURI(f))}" target="_blank"><img src="${esc(encodeURI(f))}" class="trimg" alt="${esc(f.split('/').pop())}"></a>`).join('')
    + (ft ? `<p class="ev">${esc(ft.cmd || '完整測試')}：${ft.pass !== undefined ? `通過 ${esc(ft.pass)}` : ''}${ft.fail !== undefined ? `、失敗 <b class="${Number(ft.fail) ? 'c-fail' : 'c-ok'}">${esc(ft.fail)}</b>` : ''}${ft.log ? `（${evLink(ft.log)}）` : ''}${ft.note ? `；${rich(ft.note)}` : ''}</p>` : '<p class="ev">收尾還沒跑完整測試。</p>')
    + (cmp ? `<p class="ev">${cmp.head ? `比對開工前基準線（${esc(cmp.head)}）` : '沒有開工前基準線，失敗全算新增'}：新增失敗 <b class="${cmp.added.length ? 'c-fail' : 'c-ok'}">${cmp.added.length}</b>、既有失敗 ${cmp.existing.length}、已修好 ${cmp.fixed.length}${cmp.log ? `（${evLink(cmp.log)}）` : ''}</p>`
      + [['新增失敗', cmp.added], ['既有失敗（開工前就失敗）', cmp.existing], ['已修好', cmp.fixed]].map(([t, ks]) => (ks.length ? `<p class="ev">${t}：</p>${ul(ks.map(esc))}` : '')).join('') : '<p class="ev">收尾還沒比對開工前的測試基準線。</p>')
    + `<p class="ev">只靠自動測試驗證的 AC ${cards.filter((c) => c.mode === 'auto').length} 條：通過 ${autoN} 條。</p>`;
  const verifyBody = verify ? `${ul(violations.map((v) => `<b>${esc(v.clause)}</b> ${rich(v.what)} ${vLoc(v)}`), '沒有違反「不做什麼」與「必須不變」')}<p class="ev">看過：${list(verify.checked).map(esc).join('、') || '—'}；細節見附錄「收尾驗收」。</p>` : '<p class="ev">收尾驗收還沒跑。</p>';
  const overview = `${glos}${conclBox}\n${devBox}\n${progBox}\n${tileBox}\n<div class="cols">${box('自動測試結果總圖', testBody)}${box('收尾驗收', verifyBody)}</div>`;

  // ── 驗收條件 ──
  const side = sliceList.map((s) => {
    const cs = cardsOf(s);
    // 小標記同範本 JS 的 syncStatus：非符合的判定各幾條（JS 載入後會從卡片重算）
    const badges = ['wait', 'fail', 'todo', 'na'].map((v) => { const k = cs.filter((c) => c.verdict === v).length; return k ? `<span class="mini v-${CLS[v]}">${VERDICTS[v]} ${k}</span>` : ''; }).join('');
    return `<details class="sg" data-slice="${esc(s.id)}"><summary><span class="car"></span><a class="sl" href="#slice=${esc(s.id)}" title="${esc(s.title)}"><b>${esc(s.id)}</b> ${esc(s.title)}</a><span class="cnt">${cs.length}</span></summary><div class="badges">${badges}</div>`
      + (cs.length ? cs.map((c) => `<a class="acl" href="#ac=${esc(c.ac)}" data-ac="${esc(c.ac)}"><span class="dot d-${CLS[c.verdict]}"></span>${esc(c.ac)}${c.q ? `<em class="qs">第${esc(c.q)}題</em>` : ''}<small>${c.mode === 'auto' ? '自動' : '實機'}</small></a>`).join('') : '<div class="emp">沒有驗收條件</div>')
      + '</details>';
  }).join('');
  const chip = (f, v, label) => `<button class="chip" data-f="${f}" data-v="${esc(v)}">${esc(label)}</button>`;
  const kinds = [...new Set(cards.map((c) => c.kind).filter(Boolean))];
  const fbar = `<div class="fbar"><div class="crumb" id="crumb"></div>`
    + `<div class="frow"><span class="lab">判定</span>${chip('verdict', 'all', '全部')}${['pass', 'wait', 'na', 'fail', 'todo'].map((v) => chip('verdict', CLS[v], VERDICTS[v])).join('')}</div>`
    + `<div class="frow"><span class="lab">驗證方式</span>${chip('kind', 'all', '全部')}${chip('kind', 'auto', '自動測試')}${chip('kind', 'manual', '實機／人工')}</div>`
    + `<div class="frow"><span class="lab">AC 類型</span>${chip('type', 'all', '全部')}${kinds.map((k) => chip('type', k, k)).join('')}<span style="flex:1"></span><button class="btn" onclick="readMode(this)">細讀模式（展開全部細節）</button></div></div>`;
  const sections = sliceList.map((s) => `<h3 class="sh" data-slice="${esc(s.id)}"><a href="#slice=${esc(s.id)}">${esc(s.id)}　${esc(s.title)}</a><span class="sst">${esc(sliceStat(s))}</span><span class="scm">${commitsOf(s).map(esc).join('／')}</span></h3>${cardsOf(s).map((c) => card(c, sliceById.get(c.parent))).join('')}`).join('\n');
  const acPage = `<div class="acwrap"><aside><div class="sidetools"><button class="btn" id="expAll">全部展開</button><button class="btn" id="colAll">全部收合</button><button class="btn" id="expBad">只展開有待辦的</button></div><a class="all" href="#tab=acs">全部驗收條件（${stats.total}）</a>${side}</aside>
<div class="acmain">${glos}${fbar}<div id="none" class="none">沒有符合條件的驗收條件</div>${sections}</div></div>`;

  // ── 實測題對照 ──
  const qRow = (q) => {
    const ans = q.state === 'done' ? `<br><span class="ev">已回覆：${esc(q.answer)}</span>` : '';
    if (q.ac && !q.gap) return `<tr data-ac="${esc(q.ac)}" data-q="${q.n}"><td class="qno">第 ${q.n} 題</td><td>${acLink(q.ac)}</td><td class="qsl"></td><td>${multi(q.text)}${ans}</td><td class="qst"></td></tr>`;
    const label = q.state === 'done' ? '已回覆' : q.state === 'settled' ? '已決定' : '待回覆', cls = q.state === 'open' ? 'manual' : 'pass';
    const gap = (q.text.match(/^GAP-\d+/) || [''])[0];
    return `<tr class="${[q.gap ? 'gap' : '', q.state === 'open' ? 'open' : ''].filter(Boolean).join(' ')}" data-q="${q.n}"><td class="qno">第 ${q.n} 題</td><td>${[gap ? `<a href="#tab=appx">${esc(gap)}</a>` : '', q.ac ? acLink(q.ac) : ''].filter(Boolean).join('／') || '—'}</td><td>${esc(q.slice || '—')}${q.gap ? '（決策題）' : ''}</td><td>${multi(q.text)}${q.state === 'settled' && q.def ? `<br><span class="ev">照預設：${esc(q.def)}</span>` : ans}</td><td class="qst"><span class="dst ${cls}">${label}</span></td></tr>`;
  };
  const waits = cards.filter((c) => c.verdict === 'wait');
  const todoPage = `<section class="box" id="qmap"><h2>實測題對照（ISSUES.md ${esc(id)} 待確認）</h2><div class="frow" style="margin-bottom:6px"><button class="chip on" data-qf="all">全部</button><button class="chip" data-qf="open">只看未完成</button></div>`
    + (qs.length ? `<table class="qt"><tr><th>題號</th><th>AC</th><th>切片</th><th>內容</th><th>狀態</th></tr>${qs.map(qRow).join('')}</table>` : '<p class="ev">ISSUES.md 沒有這張單的待確認。</p>') + '</section>\n'
    + box(`剩餘人工實測（${waits.length} 條）`, ul(waits.map((c) => `${acLink(c.ac)} ${rich(c.waitFor || c.plain)}`), '沒有')) + '\n'
    + box('要你執行的發版步驟', ul(humanSteps.map(rich), '沒有'));

  // ── 附錄 ──
  const ap = [
    ['slices', '切片狀態', table(['切片', '名稱', '條數', '狀態', '擋住關係', 'commit'], sliceList.map((s) => [`<a href="#slice=${esc(s.id)}">${esc(s.id)}</a>`, esc(s.title), String(cardsOf(s).length), esc(sliceStat(s)), esc(s.blockedBy.join('、') || '—'), commitsOf(s).map(esc).join('、') || '—']))],
    ['base', '舊行為基準線', table(['基準', '內容', '驗證方式'], [...list(plan?.baseline).map((b) => [esc(b.id), rich(b.text), rich(b.verify)]), ...baseline.map((b) => [`${esc(b.slice)}：${esc(b.title)}`, rich(b.text), rich(b.verify)])])],
    ['gap', '自動套用的決策', table(['切片', '決策', '理由', '如何回退'], decisions.map((d) => [esc(d.slice), `${d.gap ? `${esc(d.gap)}：` : ''}${rich(d.text)}`, rich(d.why), rich(d.revert)]))],
    ['fix', '自行修復紀錄', table(['切片', 'AC', '假設', '改法', '結果'], repairs.map((r) => [esc(r.slice), esc(r.ac || '—'), rich(r.hypothesis), rich(r.change), rich(r.result)]))],
    ['handoff', '切片交接', table(['切片', '改了哪些檔與函式', '新增公開成員', '下一片注意'], handoffs.map((h) => [esc(h.slice), list(h.files).map((f) => `<code>${esc(f.path)}</code>${list(f.symbols).length ? `：${list(f.symbols).map(esc).join('、')}` : ''}`).join('<br>'), list(h.publicMembers).map((p) => `<code>${esc(p)}</code>`).join('<br>') || '—', list(h.notes).map(rich).join('<br>') || '—']))],
    ['model', '子代理模型選擇', table(['切片', '模型與理由'], models.map((x) => [esc(x.slice), rich(x.text)]))],
    ['final', '收尾紀錄', `${ul(list(final?.notes).map(multi), '收尾還沒寫紀錄')}${list(final?.evidence).length ? `<p class="ev">收尾證據：${final.evidence.map(evLink).join('、')}</p>` : ''}`],
    ['verify', '收尾驗收', verify ? `<p class="ev">驗收子代理只比對 diff 是否違反「不做什麼」（N）與「必須不變」（B）${verify.model ? `；模型 ${esc(verify.model)}` : ''}；看過：${list(verify.checked).map(esc).join('、') || '—'}</p>${table(['約束', '位置', '改了什麼', '為什麼違反', '信心'], violations.map((v) => [esc(v.clause), vLoc(v) || '—', rich(v.what), rich(v.why), esc(v.confidence)]), '沒有違反約束')}${ul(list(verify.notes).map(rich), '')}` : '<p class="ev">收尾驗收還沒跑。</p>'],
    ['retro', '回顧建議', ul(list(final?.retro).map(rich))],
    ['temp', '暫時檔清單', ul(temp.map((t) => `${esc(t.slice)}：<code>${esc(t.text)}</code>`), '暫時檔：無')],
    ['usage', '用量統計', usage || `${MARK_START}${MARK_END}`],
  ];
  const appPage = `<div class="frow" style="margin-bottom:10px"><button class="chip on" data-ap="all">全部</button>${ap.map(([k, t]) => `<button class="chip" data-ap="${k}">${t}</button>`).join('')}</div>${ap.map(([k, t, body]) => `<section class="box ap" data-ap="${k}"><h2>${t}</h2>${body}</section>`).join('\n')}`;

  // ── 成果摘要：獨立的第一頁，給沒參與開發的人看這份 spec 為什麼做、做了什麼、有什麼結果、接下來呢（不談切片與 AC）──
  const brief = briefOf(final);
  const hasBrief = !!(brief.headline || brief.items.length);
  const paras = (title, ss) => (ss.length ? box(title, ss.map((r) => `<p class="lead">${rich(r)}</p>`).join('')) + '\n' : '');
  const briefPage = hasBrief ? paras('為什麼要做', brief.why)
    + `<div class="box" id="brief"><h2>這次改了什麼</h2>${brief.headline ? `<p class="lead">${rich(brief.headline)}</p>` : ''}`
    + (brief.items.length ? `<ul class="dev">${brief.items.map((x) => `<li>${x.tag ? `<span class="tag${BRIEF_CLS[x.tag] ? ' ' + BRIEF_CLS[x.tag] : ''}">${esc(x.tag)}</span>` : ''}<span class="dv">${rich(x.text)}</span></li>`).join('')}</ul>` : '') + '</div>\n'
    + paras('結果', brief.result) + paras('接下來', brief.next) : '';

  const pend = stats.wait + stats.fail;
  return `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<!-- 這份報告由工作台 report-cli.js 從 ${esc(id)}_evidence/slices/*.json 組出，不要手改；要改內容改 JSON 再重跑指令。版面範本在工作台 v2/core/spec/report/report-theme/ -->
<title>${esc(title)}</title><style id="cc-report-css">
${theme.css}</style><script id="cc-report-js">
${theme.js}</script></head>
<body>
<header><div class="hrow"><h1>${esc(title)}｜${devDone && final ? '最終版' : '開發中'}</h1><div class="tools"><input id="q" type="search" placeholder="搜尋 AC、內容、測試名（Esc 清除）">
<button class="btn" onclick="toggleTheme()">淺色／深色</button></div></div>
<nav class="tabs">${hasBrief ? '<button class="tab" data-tab="brief">成果摘要</button>' : ''}<button class="tab" data-tab="overview">總覽</button><button class="tab" data-tab="acs">驗收條件<span class="n" id="cnt-acs">${stats.total}</span></button><button class="tab" data-tab="todo">實測題對照<span class="n${pend ? ' hot' : ''}">${pend}</span></button><button class="tab" data-tab="appx">附錄</button></nav></header>

${hasBrief ? `<section class="page" id="p-brief">\n${briefPage}</section>\n` : ''}
<section class="page" id="p-overview">
${overview}
</section>

<section class="page" id="p-acs">${acPage}</section>

<section class="page" id="p-todo">
${todoPage}
</section>

<section class="page" id="p-appx">${appPage}</section>
<div class="lb" id="lb" onclick="this.style.display='none'"><img alt=""></div>
</body></html>
`;
}

// ── 讀專案：git、ISSUES.md（report-cli.js 與 routes/spec.js 的「開啟報告」共用）──
function gitOut(dir, args) {
  try { return execFileSync('git', ['-C', dir, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8', windowsHide: true, timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
}
/** 報告所在的 repo 根目錄與主工作目錄（worktree 時不同；非 git 專案兩者都退回 docs/specs 的上兩層） */
export function rootsOf(specsDir) {
  const top = (gitOut(specsDir, ['rev-parse', '--show-toplevel']) || '').trim();
  const common = (gitOut(specsDir, ['rev-parse', '--path-format=absolute', '--git-common-dir']) || '').trim();
  const root = top ? path.resolve(top) : path.resolve(specsDir, '..', '..');
  return { root, main: common ? path.dirname(path.resolve(common)) : root, git: !!top };
}
/** 帶 [<編號> AC…] 標記的 commit：{ AC: [短 hash，舊到新] }（同 spec-report-guard.cjs 的 chainProblems） */
export function acCommits(root, id) {
  const log = gitOut(root, ['log', '--all', '--reverse', '--format=%h%x00%B%x1e', '--fixed-strings', `--grep=[${id} `, '-n', '2000']) || '';
  const tag = new RegExp(`\\[${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+([^\\]]+)\\]`, 'gi'), out = {};
  for (const rec of log.split('\x1e')) {
    const [h, body] = rec.replace(/^\s+/, '').split('\0');
    if (!h || !body) continue;
    for (const m of body.matchAll(tag)) for (const a of m[1].match(/AC\d+\.\d+/g) || []) { out[a] ||= []; if (!out[a].includes(h)) out[a].push(h); }
  }
  return out;
}
/** ISSUES.md 那一行的待確認（repo 根目錄優先，worktree 時退回主工作目錄） */
export function asksOf(roots, id) {
  for (const d of [roots.root, roots.main]) {
    const text = readAllText(d); // 結案後可能已搬進 ISSUES-archive.md
    if (text === null) continue;
    return parseIssues(text).find((it) => it.id.toUpperCase() === id.toUpperCase())?.asks || [];
  }
  return [];
}
/** 組出 file（<編號>_報告.html）的內容：plan 由呼叫端給（spec 執行紀錄的 steps.spec.out，沒有就 null） */
export function assemble(file, plan) {
  const specsDir = path.dirname(path.resolve(file));
  const id = path.basename(file).replace(/_報告\.html$/i, '');
  const roots = rootsOf(specsDir);
  const { slices, final, verify, errors } = loadSlices(specsDir, id);
  let compare = null;
  try { compare = JSON.parse(fs.readFileSync(path.join(specsDir, `${id}_evidence`, 'fulltest-compare.json'), 'utf8')); } catch { /* 還沒比對 */ }
  return {
    id, roots, sliceCount: slices.length,
    ...buildReport({ id, plan, slices, final, verify, compare, errors, asks: asksOf(roots, id), commits: roots.git ? acCommits(roots.root, id) : {}, exists: (rel) => fs.existsSync(path.join(specsDir, rel)), usage: existingUsage(file) }),
  };
}

/** 寫報告：原本 html 裡的用量表（cc-usage 標記之間）搬進新 html；原子寫入 */
export function existingUsage(file) {
  let old = '';
  try { old = fs.readFileSync(file, 'utf8'); } catch { return ''; }
  const i = old.indexOf(MARK_START), j = i >= 0 ? old.indexOf(MARK_END, i) : -1;
  return j >= 0 ? old.slice(i, j + MARK_END.length) : '';
}
export function writeReport(file, html) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, html);
  fs.renameSync(tmp, file);
}
