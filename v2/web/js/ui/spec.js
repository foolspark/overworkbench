// spec.js — 需求規格（spec 插件）：輸入原始需求 → 看 AI 自動跑五步 → 一次問完 → 看企劃大綱 → 寫出規格 → 開新對話照 spec 開發。
// 關掉圖層只是收起：流程在伺服器繼續跑，停下來等你或完成時會提示，再按頂列的 Spec 按鈕接回來。
// 畫面用字串模板（所有外部文字都經 esc() 跳脫；spec 預覽經 spec-md.js，也是先整段跳脫）。
import { $ as $1, toast, copyText, icon, iconHtml, withIconHtml } from '../util.js';
import { api, bus } from '../api.js';
import { openLayer, confirmBox, ask, menu } from './layer.js';
import { onContextMenu } from '../longpress.js';
import { openNewConversation } from './newconv.js';
import { mdToHtml } from '../spec-md.js';
import { groupRuns, devStatus, limitRuns, RUN_FILTERS, filterRuns, countRuns, mergeSummary, driftBadge } from '../spec-list-map.js';
import { rebaseClick, rebaseSectionHtml, panelLocks } from '../spec-rebase-map.js';
import { specCostText } from '../cost-view.js';
import { costListText, costRows, costStatus, costSummary } from '../spec-cost-map.js'; // T-039 R4：清單合計、切片成本表（純函式）
import { howWhyHtml } from '../spec-howwhy.js';
import { goalBarHtml, goalAskOpts, goalFieldHtml, answerBody, GOAL_TOAST } from '../spec-goal.js';
import { qCard, bindQCards, mustAnswer } from './qcard.js';
import { formAfterClose } from '../upgrade-map.js';
import { chipOrder, defaultProject, recentMenu } from '../recent-map.js';
import { sampleId, tagText, prefixError } from '../spec-prefix-map.js';
import { runMetrics, metricsText, summarizeMetrics, summaryText, roundText, unpassed, doneToastText, reviewWaitHtml, reviewDepthOptions, depthDesc } from '../spec-metrics-map.js';
import { S as G, bgPick } from '../store.js';
import { crossCandidates, defaultCrossAgent, agentLabel } from '../agents-map.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const base = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || p;
const list = (a) => (Array.isArray(a) ? a : []);

const S = { meta: null, runs: [], cur: null, view: 'new', form: null, drafts: {}, fold: {}, loaded: false, gaps: {}, report: {}, choosing: {}, since: {} };
// 結果面板落後列用的 drift：列表摘要（GET 與 ws 推播）那一份（T-027 R9）
const driftOf = (r) => S.runs.find((x) => x.id === r.id)?.drift;
// 判讀 done 的面板打開時問一次 POST drift（不寫 run.json、不叫 AI），拿 sinceJudge（判讀後又多幾筆 commit，T-027 R13）；
// 同一份判讀（token）只問一次，S.since[id]＝{ token, n }
function loadSinceJudge(r) {
  const tk = r.rebase?.status === 'done' ? r.rebase.token : null;
  if (!tk || S.since[r.id]?.token === tk) return;
  S.since[r.id] = { token: tk, n: null };
  call('POST', `/api/spec/runs/${r.id}/drift`).then((x) => {
    if (S.since[r.id]?.token !== tk) return;
    S.since[r.id].n = x.sinceJudge;
    if (x.sinceJudge > 0 && root && S.view === 'run' && S.cur?.id === r.id) renderRun();
  }).catch(() => { /* 只是提示，失敗就不顯示 */ });
}
let L = null, root = null, main = null, tick = null;
const $ = (s, el = root) => el.querySelector(s);
const $$ = (s, el = root) => [...el.querySelectorAll(s)];

const STEP_ST = { pending: ['', '等待'], running: ['run', '執行中'], waiting: ['warn', '等你'], done: ['ok', '完成'], error: ['err', '出錯'], cancelled: ['err', '已取消'] };
const RUN_ST = { running: ['run', '執行中'], waiting: ['warn', '等你回覆'], done: ['ok', '完成'], error: ['err', '出錯'], cancelled: ['err', '已取消'] };
// T-024 R6：照樣寫檔、審查沒通過的完成紀錄改顯示「審查未通過」（側欄摘要看 metrics.passed，詳細頁看完整紀錄）
const runSt = (r) => (r.status === 'done' && (unpassed(r) || r.metrics?.passed === false) ? ['warn', '審查未通過'] : RUN_ST[r.status] || ['', r.status]);
const MODE_DESC = {
  gate: ['關鍵題才停（建議）', '只在改錯很難回頭、或會卡住後面的問題停下來問你，其他照 AI 的建議自動往下；企劃大綱寫好會停一次給你看。'],
  auto: ['全自動', '完全不停，全部照 AI 的建議做到寫出規格；沒經你確認的重要決定會標「⚠ 未確認」，列在最前面讓你事後檢查。'], // emoji-ok：引用 spec 檔內的實際標記
  step: ['每步確認', '每一步做完都停下來，讓你看過、補充或重做；每一輪問題都會停下來問你，能回頭的題先幫你選好建議答案。比較花時間，適合重要的需求。'],
};
const MODELS = [['opus', 'Opus（品質最好、最貴）'], ['sonnet', 'Sonnet（較快、較便宜）'], ['haiku', 'Haiku（最快最便宜，適合試跑）'], ['default', 'claude 預設']];
const quadrant = (s) => {
  if (!s) return '';
  const how = { '清楚/便宜': '直接改', '模糊/便宜': '原型先行', '清楚/貴': '先錄基準線、寫驗收測試再改', '模糊/貴': '切小段、每段都能回頭' }[`${s.clarity}/${s.costOfError}`];
  return `${s.clarity}、改錯${s.costOfError}${how ? ` → ${how}` : ''}`;
};

// v2 的 API 一律回 { ok, ... }；失敗丟錯讓呼叫端 toast（撞號的 409 另帶 next＝下一個可用編號，掛在 Error 上）
async function call(method, path, body) {
  const r = method === 'GET' ? await api.get(path) : await api.post(path, body || {});
  if (!r.ok) {
    const err = new Error(r.off ? '「需求規格」插件沒有啟用' : r.error || '失敗');
    if (r.next) err.next = r.next;
    throw err;
  }
  return r;
}
// base：重跑、修訂前累加的毫秒數（steps[x].spentMs），計時接著累加不歸零
const dur = (a, b, base = 0) => { if (!a) return ''; const s = Math.max(0, Math.round(((b ? new Date(b) : new Date()) - new Date(a) + (Number(base) || 0)) / 1000)); return s >= 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${s} 秒`; };
const copy = (text, what = '已複製') => toast(copyText(text) ? what : '複製失敗，請手動選取');

// ── 側欄紀錄 ─────────────────────────────────────────
// T-039 D11：本檔只做檔內分區、不拆檔，依三子系統：需求流程（flow）、工具鏈（toolchain）、報告（report）
// ── 子系統：需求流程（flow）：側欄紀錄、起始畫面、執行畫面、等你回覆 ──
const summaryOf = (r) => ({ id: r.id, createdAt: r.createdAt, status: r.status, waiting: r.waiting, ticketId: r.input.ticketId, title: r.steps.classify?.out?.title || r.input.raw.slice(0, 30), project: r.input.project, mode: r.input.mode, file: r.result?.file || null, dev: r.dev?.at || null, metrics: runMetrics(r), cost: costSummary(r) }); // cost：ws 事件也帶最新成本（和 GET 清單同一份算法）
// ws 事件不含 ISSUES 狀態：沿用上一次 GET /api/spec/runs 拿到的 issueStatus；落後欄位 drift 照 mergeSummary 的規則（T-027 R7）
function upsert(sum) { const i = S.runs.findIndex((x) => x.id === sum.id); if (i >= 0) S.runs[i] = mergeSummary(S.runs[i], sum); else S.runs.unshift(sum); }
function runBadge(r) {
  const d = devStatus(r);
  if (d) return `<span class="badge ${d[0]}">${d[1]}</span>`;
  if (r.status === 'running') return '<span class="spin"></span>';
  const [c, t] = runSt(r);
  return `<span class="badge ${c}">${r.status === 'waiting' && r.waiting?.kind === 'continue' ? '等你確認' : t}</span>`;
}
// 群組收合：被收合組的 projKey，存 localStorage（預設全部展開）；和步驟卡片的 S.fold 分開
const FOLD_KEY = 'cc2.specFold';
const grpFold = (() => { try { return new Set(JSON.parse(localStorage.getItem(FOLD_KEY)) || []); } catch { return new Set(); } })();
function toggleGrp(key) {
  if (grpFold.has(key)) grpFold.delete(key); else grpFold.add(key);
  localStorage.setItem(FOLD_KEY, JSON.stringify([...grpFold]));
  renderList();
}
// 組內「更多」（T-008）：按過的組 key，只記在這次開啟期間（關閉圖層就清空，不存 localStorage）
const expanded = new Set();
function toggleMore(key, byKey) {
  if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
  renderList();
  // 鍵盤切換後焦點留在同一組的「更多」列（innerHTML 重建會丟掉焦點），才能接著再按一次
  if (byKey) $$('[data-more]').find((el) => el.dataset.more === key)?.focus();
}
// 側欄篩選：分類記在 localStorage，關鍵字只留在這次開著的面板
const FILTER_KEY = 'cc2.specFilter';
const listFilter = { cat: (() => { try { const c = localStorage.getItem(FILTER_KEY); return RUN_FILTERS.some(([k]) => k === c) ? c : 'all'; } catch { return 'all'; } })(), q: '' };
function renderChips() {
  const box = $('.sp-chips'); if (!box) return;
  const n = countRuns(S.runs);
  box.innerHTML = RUN_FILTERS.map(([k, t]) => `<button class="chip ${listFilter.cat === k ? 'on' : ''}" data-cat="${k}" aria-pressed="${listFilter.cat === k}">${esc(t)}<span class="n">${n[k]}</span></button>`).join('');
  $$('[data-cat]', box).forEach((b) => b.onclick = () => { listFilter.cat = b.dataset.cat; try { localStorage.setItem(FILTER_KEY, listFilter.cat); } catch { /* */ } renderList(); });
}
function renderList() {
  if (!root) return;
  renderChips();
  const ul = $('.sp-list');
  const runs = filterRuns(S.runs, listFilter);
  const filtering = listFilter.cat !== 'all' || listFilter.q.trim();
  if (!S.runs.length) { ul.innerHTML = '<div class="empty">還沒有紀錄</div>'; }
  else if (!runs.length) { ul.innerHTML = '<div class="empty">沒有符合的紀錄</div>'; }
  else {
    const item = (r) => `<div data-id="${esc(r.id)}" class="it ${S.view === 'run' && S.cur?.id === r.id ? 'cur' : ''}">
    <div class="t">${esc(r.ticketId)} ${runBadge(r)}${driftBadge(r)}</div><div class="s">${esc(r.title)}</div><div class="s">${esc(String(r.createdAt).slice(5, 16).replace('T', ' '))}</div>${costListText(r.cost) ? `<div class="s sp-cost-s">${esc(costListText(r.cost))}</div>` : ''}</div>`;
    // 清單上方：最近 10 筆已完成的流程指標（T-019 R4）
    const sum = summaryText(summarizeMetrics(S.runs));
    ul.innerHTML = (sum ? `<div class="hint sp-metrics" title="照建議比例、平均漏問、第 5 步平均審查輪數與通過率">${esc(sum)}</div>` : '') + groupRuns(runs).map((g) => {
      const closed = grpFold.has(g.key);
      return `<div class="grp ${closed ? 'closed' : ''}"><div class="grp-h" data-grp="${esc(g.key)}" title="${esc(g.project)}">
      <span class="tw">${iconHtml('chevron-down')}</span><span class="gt">${esc(g.name)}</span><span class="n">(${g.runs.length})</span>${g.waiting ? '<span class="badge warn">等你回覆</span>' : ''}</div>
      <div class="grp-b">${closed ? '' : groupBody(g, item, filtering)}</div></div>`;
    }).join('');
  }
  $$('[data-grp]', ul).forEach((h) => h.onclick = () => toggleGrp(h.dataset.grp));
  $$('[data-id]', ul).forEach((li) => li.onclick = () => openRun(li.dataset.id));
  $$('[data-more]', ul).forEach((el) => {
    el.onclick = () => toggleMore(el.dataset.more);
    el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleMore(el.dataset.more, true); } };
  });
  updateTopBtn();
}
// 篩選中不折「更多」：篩出來的都列出
function groupBody(g, item, filtering = false) {
  const open = filtering || expanded.has(g.key);
  const { shown, toggle } = limitRuns(g.runs, { open, curId: S.view === 'run' ? S.cur?.id : null });
  return shown.map(item).join('') + (toggle == null ? ''
    : `<div class="sp-more" role="button" tabindex="0" data-more="${esc(g.key)}">${withIconHtml(open ? 'chevron-up' : 'chevron-down', toggle)}</div>`);
}
// 頂列 Spec 按鈕：有在等你的紀錄時亮起
function updateTopBtn() {
  const btn = $1('#spec-btn'); if (!btn) return;
  btn.classList.toggle('working', S.runs.some((r) => r.status === 'running'));
  btn.classList.toggle('ready', S.runs.some((r) => r.status === 'waiting'));
}

// ── 步驟列 ─────────────────────────────────────────
function stepper(run) {
  const items = [{ id: 'intake', label: '收件', sub: '輸入原始需求' }, ...S.meta.steps];
  return `<div class="stepper">${items.map((s, i) => {
    let cls = '';
    if (!run) cls = s.id === 'intake' ? 'now' : '';
    else cls = s.id === 'intake' ? 'done' : run.steps[s.id].status;
    return `<div class="st ${cls}"><b>${i}. ${esc(s.label)}${cls === 'done' ? ' ' + iconHtml('check', 'ok') : ''}</b>${esc(s.sub)}</div>`;
  }).join('')}</div>`;
}

// ── 起始畫面：輸入原始需求 ───────────────────────────
// 起始表單的預設欄位（一般開啟；從別的插件升級過來時再疊上預填，T-007 R8）
function newForm() {
  const p = S.meta.prefs || {};
  return { raw: '', who: '', when: today(), channel: '聊天訊息', project: defaultProject(p), ticketId: '', autoId: true, owner: p.owner || '', mode: p.mode || 'gate', model: p.model || 'opus', maxRounds: p.maxAskRounds ?? 8, review: ['simple', 'standard', 'detail'].includes(p.review) ? p.review : 'standard', info: null, infoErr: '', cross: false, crossAgent: null };
}
// 交叉審查（T-014 R1、R2）：第二家候選＝做得到需求規格、扣掉主 AI；沒有候選就不出這一欄（表單和改動前相同）。勾選框每次新表單都不勾
const label = (id) => agentLabel(G.agents, id);
// 還沒用真實需求跑過的功能（12-07 查 spec 執行紀錄：交叉審查、從上一段帶 brief 都是 0 筆）；實跑驗證過就拿掉
const TEST_TAG = '<span class="badge warn" title="還沒用真實需求跑過驗證，結果可能不穩">測試功能</span>';
const crossMeta = (r, label) => (r.input.cross?.agent ? `｜交叉審查：${label(r.input.cross.agent)}${r.input.cross.off ? '（已停用）' : ''}` : '');
function crossField(f, p) {
  const primary = bgPick('spec')?.agent, cands = crossCandidates(G.agents, G.settings, primary);
  if (!cands.length) return '';
  const cur = cands.includes(f.crossAgent) ? f.crossAgent : defaultCrossAgent(p, cands);
  return `<div class="field"><label>9. 請第二家 AI 一起檢查（選填） ${TEST_TAG}</label>
      <div class="row"><label class="hint"><input type="checkbox" id="f-cross" ${f.cross ? 'checked' : ''}> 讓第二家 AI 也幫忙出題和檢查</label>
      <select id="f-cross-agent">${cands.map((id) => `<option value="${esc(id)}" ${id === cur ? 'selected' : ''}>${esc(label(id))}</option>`).join('')}</select></div>
      <div class="hint">你已啟用 ${esc([primary, ...cands].map(label).join('、'))}，可以讓另一家 AI 也幫忙出題和檢查規格，找出單一 AI 看不到的盲點。會多花一些費用。</div></div>`;
}
function renderNew() {
  S.view = 'new'; S.cur = null;
  const p = S.meta.prefs || {};
  const f = S.form || (S.form = newForm());
  const channels = ['聊天訊息', '會議', '信件', '口頭', '表單／Issue', '自己想到', '其他'];
  main.innerHTML = `${stepper(null)}
  <div class="card">
    <h2>輸入原始需求</h2>
    <p class="hint">送出後，AI 會照個人版流程自動跑完：分類 → 詳細掃描（只讀現在的程式碼與歷史）→ 一次問完（依答案追問到沒有問題）→ 草案與審查（不問人，出一份文件給你看）→ 寫出規格到目標專案的 <code>docs/specs/</code>。可以關掉這個視窗去做別的，停下來等你或跑完時會提示。</p>
    ${f.brief ? briefField(f.brief) : ''}
    <div class="field"><label for="f-raw">1. 需求原文</label>
      <textarea id="f-raw" rows="9" placeholder="逐字貼上需求原文，不要先整理或翻譯。&#10;例：「匯出報表很慢，有時候還會失敗。我們想一次匯出整年的資料。」">${esc(f.raw)}</textarea>
      <div class="hint">直接貼上對方說的話，不用整理。原文會原封不動寫進規格，之後可以回頭核對對方真正說了什麼。<span id="f-count"></span></div></div>
    <div class="field"><label>2. 需求從哪來（選填）</label>
      <div class="row"><input id="f-who" placeholder="誰（例：企劃、PM、自己）" value="${esc(f.who)}"><input id="f-when" type="date" value="${esc(f.when)}">
      <select id="f-channel">${channels.map((c) => `<option ${c === f.channel ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div></div>
    <div class="field"><label for="f-project">3. 要改的專案資料夾</label>
      <div class="row"><input id="f-project" class="grow" placeholder="C:\\Users\\...\\專案資料夾" value="${esc(f.project)}"><button id="f-pick">${withIconHtml('folder-open', '瀏覽…')}</button></div>
      <div class="chips">${chipOrder(p).map((c) => `<span class="chip${c.pinned ? ' pinned' : ''}" data-dir="${esc(c.dir)}" data-pinned="${c.pinned ? 1 : ''}" title="${esc(c.dir)}">${c.pinned ? iconHtml('pin') : ''}${esc(base(c.dir))}</span>`).join('')}</div>
      <div id="f-info" class="proj-info"></div></div>
    <div class="field"><label>4. 需求編號與負責人</label>
      <div class="row"><input id="f-ticket" placeholder="${esc(sampleId(f.info?.prefix))}" size="12" value="${esc(f.ticketId)}"><input id="f-owner" placeholder="負責人" size="16" value="${esc(f.owner)}">
      <span class="hint">編號會寫進之後的 commit 訊息，方便追查，例：<code id="f-tag">${esc(tagText(f.ticketId, f.info?.prefix))}</code></span></div>
      <div class="row"><label for="f-prefix" class="hint">編號開頭的字母</label><input id="f-prefix" placeholder="T" size="8" value="${esc(f.info?.prefix || '')}" ${f.info ? '' : 'disabled'}>
      <span id="f-prefix-msg" class="hint">${esc(PREFIX_HINT)}</span></div></div>
    <div class="field"><label>5. 要多常停下來問你</label>
      <div class="modes">${Object.entries(MODE_DESC).map(([k, [t, d]]) => `<button class="mode ${k === f.mode ? 'sel' : ''}" data-mode="${k}"><b>${esc(t)}</b><span>${esc(d)}</span></button>`).join('')}</div></div>
    <div class="field"><label for="f-model">6. AI 模型</label>
      <select id="f-model">${MODELS.map(([v, t]) => `<option value="${v}" ${v === f.model ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
      <br><span class="hint">事實查核、補掃、how／why 用這個模型。影響分析固定用 Sonnet 從 4 個角度掃描（選 Haiku 試跑時除外）。越強寫得越好，也越貴；Haiku 最快最便宜，適合先試跑。第 8 項的檢查固定用便宜的 Haiku，不受這裡影響。AI 只會讀你的專案、不會修改；大型專案可能要跑幾分鐘。</span></div>
    <div class="field"><label for="f-max-rounds">7. 一次問完追問輪數上限</label>
      <input id="f-max-rounds" type="number" min="1" max="30" step="1" size="6" value="${esc(f.maxRounds)}">
      <br><span class="hint">AI 會一輪一輪問你問題，這裡設定最多問幾輪。到了還沒問完，會先停下來讓你決定要不要繼續。建議 5～15 輪。</span></div>
    <div class="field"><label for="f-review">8. 規格檢查次數</label>
      <select id="f-review">${reviewDepthOptions().map(({ value: v, name }) => `<option value="${v}" ${v === f.review ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select>
      <span id="f-review-desc" class="hint">　${esc(depthDesc(f.review))}</span>
      <br><span class="hint">規格寫好後，另外請便宜的 AI 多檢查幾遍，找出實際使用時可能出錯的地方，並一起改好。次數越多，抓得越完整，也越花 token。</span></div>
    ${crossField(f, p)}
    <div class="go"><span id="f-err" class="hint"></span><button id="f-go" class="primary">開始，自動跑到寫出規格 →</button></div>
  </div>`;

  const sync = () => {
    f.raw = $('#f-raw').value; f.who = $('#f-who').value; f.when = $('#f-when').value; f.channel = $('#f-channel').value;
    f.owner = $('#f-owner').value; f.model = $('#f-model').value; f.maxRounds = $('#f-max-rounds').value; f.review = $('#f-review').value;
    $('#f-review-desc').textContent = `　${depthDesc(f.review)}`;
    if ($('#f-cross')) { f.cross = $('#f-cross').checked; f.crossAgent = $('#f-cross-agent').value; }
    const t = $('#f-ticket').value.trim(); if (t !== f.ticketId) { f.ticketId = t; f.autoId = false; }
    $('#f-count').textContent = f.raw ? `　${f.raw.length} 字` : '';
    $('#f-tag').textContent = tagText(f.ticketId, f.info?.prefix);
  };
  $$('input, textarea, select', main).forEach((el) => { if (el.id !== 'f-project' && el.id !== 'f-prefix') el.addEventListener('input', sync); });
  // 專案編號前綴（CC-49）：改完（change＝Enter 或離開欄位）寫進目標專案，再重查專案讓自動建議的編號跟著換
  $('#f-prefix').addEventListener('change', async (e) => {
    const msg = $('#f-prefix-msg'), v = e.target.value.trim(), bad = prefixError(v);
    if (bad) { msg.textContent = bad; msg.classList.add('err'); return; }
    if (!f.info) return;
    try { await call('POST', '/api/spec/prefix', { dir: f.info.dir, prefix: v }); } catch (err) { msg.textContent = err.message; msg.classList.add('err'); return; }
    msg.classList.remove('err'); msg.textContent = v ? `已存成 ${v.toUpperCase()}` : '已清空，照舊用 T';
    await checkProject();
  });
  let pt;
  $('#f-project').addEventListener('input', (e) => { f.project = e.target.value; clearTimeout(pt); pt = setTimeout(checkProject, 400); });
  $$('.chip[data-dir]').forEach((c) => {
    c.onclick = () => { f.project = c.dataset.dir; $('#f-project').value = f.project; checkProject(); };
    onContextMenu(c, (x, y) => menu(x, y, recentMenu(c.dataset.dir, !!c.dataset.pinned, async (body) => {
      try { S.meta.prefs = (await call('POST', '/api/spec/prefs/recent', body)).prefs; } catch (e) { toast(e.message, { err: true }); return; }
      if (root && S.view === 'new') renderNew(); // 沿用 S.form：輸入框的內容照舊
    })));
  });
  $('#f-pick').onclick = async () => {
    const b = $('#f-pick'); b.disabled = true; b.textContent = '選擇中…';
    try {
      const r = await api.get('/api/pick-dir?current=' + encodeURIComponent(f.project || ''));
      if (r.available === false) toast('瀏覽器版沒有資料夾選擇器，請直接貼上路徑');
      else if (r.dir) { f.project = r.dir; $('#f-project').value = r.dir; checkProject(); }
    } catch (e) { toast(e.message); } finally { b.disabled = false; b.innerHTML = withIconHtml('folder-open', '瀏覽…'); }
  };
  $$('.mode').forEach((b) => b.onclick = () => { f.mode = b.dataset.mode; $$('.mode').forEach((x) => x.classList.toggle('sel', x === b)); });
  $('#f-go').onclick = start;
  const un = $('#f-unprefill'); if (un) un.onclick = () => { S.form = null; renderNew(); renderList(); };
  sync();
  showInfo();
  if (f.project && !f.info) checkProject();
  $('#f-raw').focus();
}

// 從需求簡報／需求問答帶來的 brief：已決定的題會成為 D1…Dk、不再出題；還沒決定的是候選題
function briefField(b) {
  const done = list(b.open).filter((q) => q.decision).length, todo = list(b.open).length - done;
  return `<div class="field"><label>0. 從上一段帶來的 brief ${TEST_TAG}</label><div class="row"><span class="hint grow">目標：${esc(b.goal || '—')}｜已決定 ${done} 題（會成為 D1…D${done || 'k'}，不再出題）｜還沒決定 ${todo} 題</span><button id="f-unprefill">取消</button></div></div>`;
}
function showInfo() {
  const f = S.form, el = root && $('#f-info');
  if (!el) return;
  if (f.infoErr) { el.className = 'proj-info err'; el.replaceChildren(icon('circle-x'), ' ' + f.infoErr); return; }
  if (!f.info) { el.className = 'proj-info'; el.textContent = ''; return; }
  const i = f.info, g = i.git;
  el.className = 'proj-info ok';
  el.replaceChildren(icon('circle-check'), ` ${i.name}｜${g.isRepo ? `git ${g.branch} @ ${g.head}${g.dirty ? '（有未 commit 的修改）' : ''}` : '不是 git 專案（可以跑，但 spec 不會有基準 commit）'}｜docs/specs 已有 ${i.specs.length} 份`);
}
// 前綴欄與編號 placeholder 跟著目前的目標專案（CC-49）；沒有有效的專案時前綴欄停用
const PREFIX_HINT = '例如填 T，編號就是 T-001；會記在這個專案裡，留空就用 T';
let prefixDir = null; // 前綴提示屬於哪個專案：換專案時「已存成…」「格式不合」的提示要清掉，不能留給下一個專案
function syncPrefix(prefix, on = true) {
  const p = root && $('#f-prefix'); if (!p) return;
  if (document.activeElement !== p) p.value = prefix || '';
  p.disabled = !on;
  $('#f-ticket').placeholder = sampleId(prefix);
  const dir = on ? S.form?.info?.dir || null : null;
  if (dir !== prefixDir) { prefixDir = dir; const m = $('#f-prefix-msg'); m.textContent = PREFIX_HINT; m.classList.remove('err'); }
}
async function checkProject() {
  const f = S.form;
  if (!f.project.trim()) { f.info = null; f.infoErr = ''; syncPrefix(null, false); return showInfo(); }
  try {
    const { info } = await call('GET', '/api/spec/project?dir=' + encodeURIComponent(f.project.trim()));
    f.info = info; f.infoErr = '';
    if (f.autoId || !f.ticketId) { f.ticketId = info.ticketId; f.autoId = true; const t = root && $('#f-ticket'); if (t) t.value = info.ticketId; }
    if (!f.owner && info.owner) { f.owner = info.owner; const o = root && $('#f-owner'); if (o) o.value = info.owner; }
    const tag = root && $('#f-tag'); if (tag) tag.textContent = tagText(f.ticketId, info.prefix);
    syncPrefix(info.prefix);
  } catch (e) { f.info = null; f.infoErr = e.message; syncPrefix(null, false); }
  showInfo();
}
async function start() {
  const f = S.form, err = $('#f-err');
  err.textContent = '';
  if (!f.raw.trim()) { err.textContent = '請先輸入原始需求'; $('#f-raw').focus(); return; }
  if (!f.info) { await checkProject(); if (!f.info) { err.textContent = '請先選一個存在的目標專案資料夾'; return; } }
  const b = $('#f-go'); b.disabled = true; b.textContent = '啟動中…';
  try {
    const { run, note, prefs } = await call('POST', '/api/spec/runs', { raw: f.raw, source: { who: f.who, when: f.when, channel: f.channel }, project: f.info.dir, ticketId: f.ticketId, owner: f.owner, mode: f.mode, model: f.model, maxAskRounds: Number(f.maxRounds), review: f.review, ...(f.brief ? { brief: f.brief } : {}), ...(f.cross && f.crossAgent ? { cross: { agent: f.crossAgent } } : {}) });
    if (prefs) S.meta.prefs = prefs; // 以伺服器存好的為準（跳過已釘選、不分大小寫去重都在後端）
    S.form = null;
    if (note) toast(note, { ms: 5000 }); // 背景工作的退路（#116）
    upsert(summaryOf(run));
    showRun(run);
  } catch (e) {
    err.textContent = e.message; b.disabled = false; b.textContent = '開始，自動跑到寫出規格 →';
    // 撞號：自動建議的編號直接換成下一號，再按一次就好；手動輸入的只提示、不改
    if (e.next && f.autoId) { f.ticketId = e.next; $('#f-ticket').value = e.next; $('#f-tag').textContent = `[${e.next} AC1.1]`; }
  }
}

// ── 執行畫面 ───────────────────────────────────────
async function openRun(id) {
  try { const x = await call('GET', '/api/spec/runs/' + id); S.gaps[id] = x.gaps || 0; S.report[id] = !!x.report; showRun(x.run); } catch (e) { toast(e.message, { err: true }); }
}
function showRun(run) {
  S.view = 'run'; S.cur = run;
  renderRun(); renderList();
}
const defaultFold = (r, id) => {
  const st = r.steps[id].status;
  if (['running', 'error', 'cancelled'].includes(st)) return false;
  if (r.waiting?.kind === 'continue' && r.waiting.step === id) return false;
  return true;
};

function renderRun() {
  if (!root) return;
  const r = S.cur;
  const title = r.steps.classify?.out?.title || '（分類中）';
  const [c, t] = runSt(r);
  main.innerHTML = `
  <div class="run-head"><div><h1>${esc(r.input.ticketId)}　${esc(title)}</h1>
    <div class="meta">${esc(r.input.project)}｜模式：${esc(MODE_DESC[r.input.mode]?.[0] || r.input.mode)}｜模型：${esc(r.input.model)}｜<span class="badge ${c}">${esc(t)}</span>${r.adjusting ? `｜調整中（第 ${r.adjusting.n} 次）` : r.versions && r.status === 'done' ? `｜版本 ${esc(r.result?.version)}` : ''}${esc(specCostText(r))}${esc(crossMeta(r, label))}${escapeCount(r) ? `｜<span class="badge warn" title="草案與審查找到第 1～3 步沒問到的事（流程缺陷）">漏問 ${escapeCount(r)} 件</span>` : ''}</div>${r.status === 'done' ? `<div class="meta sp-run-metrics">指標：${esc(metricsText(runMetrics(r)))}</div>` : ''}</div>
    <div class="acts">${['running', 'waiting'].includes(r.status) ? '<button id="r-cancel">停止</button>' : ''}${r.status !== 'running' ? '<button id="r-remove" class="danger">移除</button>' : ''}</div></div>
  ${costBlock(r)}
  ${stepper(r)}
  ${goalBarHtml(r, esc)}
  ${r.status === 'waiting' ? waitPanel(r) : ''}
  ${['error', 'cancelled'].includes(r.status) ? errorPanel(r) : ''}
  ${r.status === 'done' ? resultPanel(r) : ''}
  ${S.meta.steps.map((s, i) => stepCard(r, s, i)).join('')}
  <details class="raw"><summary>原始需求</summary><pre>${esc(r.input.raw)}</pre></details>`;
  bindRun(r);
}

// ── 子系統：報告（report）：成本表（T-039 R4）──
// 詳情頁的 token 成本表：需求流程、S1…Sn、主對話、收尾與驗收、未歸屬、開發段合計；獨立區塊放在標題列與步驟列之間，不進 resultPanel 的按鈕列
function costBlock(r) {
  if (!(r.status === 'done' || r.devCost || list(r.calls).length)) return '';
  const rows = costRows(r), st = costStatus(r);
  const head = ['calls', '輸入', '快取寫入', '快取讀取', '輸出', '合計'].map((h) => `<th>${h}</th>`).join('');
  const body = rows.map((x) => `<tr class="${x.label === '開發段合計' ? 'tot' : ''}"><td class="l">${esc(x.label)}</td>${x.cells.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('');
  return `<div class="card sp-cost"><h2>token 成本</h2>${st.map((t) => `<p class="hint">${esc(t)}</p>`).join('')}<div class="sp-cost-w"><table class="sp-cost-t"><thead><tr><th>項目</th>${head}</tr></thead><tbody>${body}</tbody></table></div></div>`;
}

const escapeCount = (r) => list(r.steps.plan?.out?.escapes).length;

function stepCard(r, s, i) {
  const st = r.steps[s.id], key = `${r.id}:${s.id}`;
  const fold = S.fold[key] ?? defaultFold(r, s.id);
  const [c, t] = STEP_ST[st.status] || ['', st.status];
  const time = st.status === 'running' ? `<span class="elapsed" data-start="${esc(st.startedAt)}" data-base="${st.spentMs || 0}">${dur(st.startedAt, null, st.spentMs)}</span>` : st.endedAt ? dur(st.startedAt, st.endedAt, st.spentMs) : '';
  let body = '';
  if (st.status === 'running') body += `<div class="log" id="log-${s.id}">${st.log.map(logLine).join('')}</div>`;
  if (st.error) body += `<div class="err-box">${esc(st.error)}</div>`;
  if (st.out || st.markdown) body += OUT[s.id](r, st);
  else if (st.status === 'pending') body += '<div class="empty">還沒輪到</div>';
  for (const n of [...(st.rerunNote ? [st.rerunNote] : []), ...(st.rerunNotes || [])]) body += `<p class="hint">重跑時的補充：${esc(n)}</p>`;
  if (st.status !== 'running' && st.log.length) body += `<details class="raw"><summary>執行紀錄（${st.log.length} 筆${st.turns ? `，${st.turns} 回合` : ''}）</summary><div class="log">${st.log.map(logLine).join('')}</div></details>`;
  if (st.out) body += `<details class="raw"><summary>原始 JSON</summary><pre>${esc(JSON.stringify(st.out, null, 2))}</pre></details>`;
  // 不會停下來問人的步驟（STEPS 沒標 asks）標色；每步確認模式照樣會在做完後停「繼續」
  const ai = !s.asks ? `<span class="ai-tag" title="這一步完全由 AI 跑，不會問你${r.input.mode === 'step' ? '（每步確認模式做完仍會停下讓你看過）' : ''}">AI 自動</span>` : '';
  return `<div class="card step ${st.status} ${fold ? 'fold' : ''}${s.asks ? '' : ' ai-only'}" data-step="${s.id}">
    <div class="sh"><span class="badge ${c}">${st.status === 'running' ? '<span class="spin"></span> ' : ''}${esc(t)}</span><h2>${i + 1}. ${esc(s.label)} ${ai}<small class="hint">原版第 ${esc(s.stage)}</small></h2>${COPY_MD[s.id] && st.markdown ? copyMdBtn(s.id) : ''}<span class="d">${time}</span></div>
    <div class="body">${body}</div></div>`;
}
const logLine = (l) => `<div class="${esc(l.kind)}" title="${esc(l.text)}">${esc(l.text)}</div>`;

const kv = (rows) => `<dl class="kv">${rows.filter((x) => x[1] !== undefined && x[1] !== '').map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
const ul = (items) => (items.length ? `<ul class="plain">${items.map((x) => `<li>${x}</li>`).join('')}</ul>` : '<div class="empty">（無）</div>');
const table = (head, rows) => (rows.length ? `<table><thead><tr>${head.map((x) => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((x) => `<td>${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '<div class="empty">（無）</div>');
const mark = (ok, warn = false) => (ok ? (warn ? iconHtml('triangle-alert', 'warn') : iconHtml('circle-check', 'ok')) : iconHtml('circle-x', 'danger'));
const lintList = (lint) => ul(list(lint).map((x) => `${mark(x.ok, x.warn)} ${esc(x.item)}${x.note ? `：${esc(x.note)}` : ''}`));

const OUT = {
  classify: (r, { out: o }) => `${kv([['一句話重述', o.restate], ['類型', o.type], ['初判規模', o.sizeGuess], ['標題', o.title]])}
    <h3>需求條目</h3>${ul(list(o.requirements).map((x) => `<b>${esc(x.id)}</b> ${esc(x.text)} <span class="badge">${esc(x.type)}</span>`))}
    <h3>不確定的地方</h3>${ul(list(o.unclear).map(esc))}
    <h3>掃描線索</h3><div class="chips">${list(o.scanHints).map((x) => `<span class="chip">${esc(x)}</span>`).join('') || '<span class="empty">（無）</span>'}</div>`,
  scan: (r, { out: o }) => {
    const qs = list(o.questions);
    return `${kv([['規模', `${o.size}${o.sizeWhy ? `（${o.sizeWhy}）` : ''}`], ['情況', quadrant(o)], ['改錯能不能回頭', o.reversible ? `${o.reversible.answer}：${o.reversible.why}` : ''], ['要別人拍板', o.needsDecision ? `${o.needsDecision.answer ? '有' : '沒有'}：${o.needsDecision.why}` : '']])}
    ${howWhyHtml(o, esc)}
    <h3>影響地圖</h3>${table(['需求', '類別', '位置', '發現', '接觸舊行為', '風險', '信心'], list(o.impacts).map((x) => [x.req, x.area, x.where, x.finding, x.contact || '—', x.risk, x.confidence]))}
    <h3>相關測試</h3>${table(['位置', '涵蓋', '守什麼', '什麼改動會紅'], list(o.tests).map((x) => [x.where, x.covers, x.guards || '—', x.breaksWhen || '—']))}
    ${list(o.structure).length ? `<h3>結構事實</h3>${table(['位置', '層級／引用方向', '對做法的限制'], o.structure.map((x) => [x.where, x.fact, x.limits || '—']))}` : ''}
    ${list(o.projectSync).length ? `<h3>專案管線連帶</h3>${table(['改了什麼', '要同步的檔', '工具', '依據'], o.projectSync.map((x) => [x.trigger, x.files, x.tool || '—', x.evidence]))}` : ''}
    ${list(o.testability).length ? `<h3>測試可行性</h3>${table(['需求', '測試層', '先例', '測法'], o.testability.map((x) => [x.req, x.layer, x.precedent, x.how || '—']))}` : ''}
    <h3>近期改動</h3>${table(['commit', '日期', '檔案', '關係'], list(o.recentChanges).map((x) => [x.commit, x.when, x.files, x.note]))}
    <h3>已查證的事實（事實題 AI 自己查完，不問人）</h3>${table(['問題', '答案', '證據'], list(o.facts).map((x) => [x.q, x.answer, x.evidence]))}
    ${list(o.docsMismatch).length ? `<h3>文件和程式不一致</h3>${table(['文件', '不一致'], o.docsMismatch.map((x) => [x.doc, x.mismatch]))}` : ''}
    ${list(o.conflicts).length ? `<h3>和舊決策的衝突（一定會問）</h3>${table(['舊決策', '出處', '需求', '這次的改動'], o.conflicts.map((x) => [x.decision, x.source, x.req, x.change]))}` : ''}
    <h3>問題</h3><p class="hint">${qs.length ? `${qs.length} 題（判斷 ${qs.filter((q) => q.kind === '判斷').length}、確認 ${qs.filter((q) => q.kind === '確認').length}），見下一步「一次問完」` : '掃描沒有出題，一次問完會再追問確認'}</p>`;
  },
  ask: (r, { out: o }) => `${o.rounds ? `<p class="hint">追問了 ${o.rounds} 輪${r.askLimitHit ? `，到上限還沒問完（沒答的照建議）` : r.askEndedEarly ? '，提前結束（沒答的照建議）' : '，問完了'}。</p>` : ''}${o.message ? msgBox(o.message) : ''}
    <h3>決策紀錄</h3>${table(['編號', '題目', '決定', '誰', '依據'], list(r.decisions).filter((d) => !/^(GAP|PQ)/.test(String(d.q))).map((d) => [d.id, `${d.q} ${d.question || ''}`, `${d.choice ? d.choice + ' ' : ''}${d.text}`, d.by, `${d.basis}${d.assumed ? '（未確認）' : ''}`]))}`,
  plan: (r, st) => {
    const rv = st.review, esc2 = list(st.out?.escapes);
    return `${esc2.length || r.askEndedEarly ? `<div class="err-box">${esc2.length ? `流程缺陷：第 1～3 步漏問了 ${esc2.length} 件，已照建議寫進大綱；不同意請帶補充重跑。` : ''}${r.askEndedEarly ? `${esc2.length ? '<br>' : ''}一次問完${r.askLimitHit ? '到上限還沒問完' : '提前結束'}，沒答的照建議寫。` : ''}</div>` : ''}
    ${esc2.length ? `<h3>漏問</h3>${table(['沒問到的事', '照建議寫成', '應該在哪裡問到'], esc2.map((x) => [x.missing, x.suggestion, x.shouldBeAsked]))}` : ''}
    ${rv ? `<p class="hint">${st.revised ? '<b>以下面的「企劃大綱」為準</b>：它是依自我審查修訂後的版本，<b>修訂後未複審</b>。審查意見針對的是修訂前的大綱，收在最下面供對照；AC 與切片細節由「寫出規格」細分。' : '<b>以下面的「企劃大綱」為準</b>：自我審查全部通過，大綱沒有修訂；AC 與切片細節由「寫出規格」細分。'}</p>` : ''}
    <h3>程式檢查（目前大綱）</h3>${lintList(st.lint)}<h3>企劃大綱（以這份為準）</h3><div class="md">${mdToHtml(st.markdown)}</div>
    ${rv ? `<details class="raw"><summary>審查過程（針對修訂前的大綱：${list(rv.checklist).filter((x) => !x.pass).length} 項沒過、${list(rv.fixes).length} 條修正${st.revised ? '，都已交給修訂' : ''}）</summary>
    ${ul(list(rv.checklist).map((x) => `${mark(x.pass)} ${esc(x.item)}${x.note ? `：${esc(x.note)}` : ''}`))}
    ${list(rv.fixes).length ? `<h3>審查要求的修正${st.revised ? '' : '（未修訂）'}</h3>${table(['位置', '問題', '改成'], rv.fixes.map((x) => [x.target, x.problem, x.suggestion]))}` : ''}</details>` : ''}`;
  },
  // T-016 R7：逐輪列出審查結果與最終結論；舊紀錄沒有 rounds／passed 時照舊依 revised 寫一句
  spec: (r, st) => `${Array.isArray(st.rounds) ? `<p class="hint"><b>${st.passed ? '可以只靠這份 spec 開工' : '還不能只靠這份 spec 開工'}</b>${st.passed ? `：第 ${st.rounds.length} 輪審查通過。` : `：已到上限 ${st.rounds.length} 輪仍未通過，沒過的項目列在定案審查段，可用「調整」修改。`}</p>
    ${ul(st.rounds.map((x) => `${mark(x.pass)} ${esc(roundText(x))}`))}`
    : st.revised ? '<p class="hint">草案已依自我審查或程式檢查修訂過。</p>' : '<p class="hint">自我審查與程式檢查全部通過，沒有修訂。</p>'}<h3>程式檢查（最終版）</h3>${lintList(st.lint)}${r.result ? `<p class="hint">輸出：<code>${esc(r.result.file)}</code></p>` : ''}`,
};
const msgBox = (m) => `<div class="field msgbox"><label>確認訊息（要轉給別人時，複製這則：一次問完、附預設）</label><textarea readonly rows="${Math.min(10, m.split('\n').length + 1)}">${esc(m)}</textarea>
  <div class="row"><button data-copy="msg">複製確認訊息</button><span class="hint">對方回覆後，把回覆貼回下面的「對方回覆原文」，照回覆點選項。</span></div></div>`;
// 要人看過整段的預覽（草案、定案）大標題右方的複製鍵（步驟卡標題、結果面板標題）：複製 Markdown 原文，方便轉給別人確認
const COPY_MD = { plan: '複製大綱', spec: '複製定案' };
// 開發對話寫的 <編號>_報告.html；還沒有時停用（存在與否由 GET run 的 report 帶來）
const reportBtn = (r) => `<button id="o-report" class="report-btn"${S.report[r.id] ? '' : ' disabled'} title="${S.report[r.id] ? `開啟 ${esc(r.input.ticketId)}_報告.html` : '還沒有報告：開發對話做完第一個切片後才會產生'}">開啟報告</button>`;
const copyMdBtn = (step) => `<button class="copy-md" data-copy-md="${step}" title="複製整段 Markdown，轉給別人確認">${COPY_MD[step]}</button>`;

// ── 等你：回答問題／確認繼續 ─────────────────────────
// 等回答的題：一次問完的每一輪照 qids 列（關鍵題才停只列要停的題）；沒有 qids 的舊紀錄照步驟篩
function waitQs(r) {
  const w = r.waiting;
  if (w.qids) return (w.qids || []).map((id) => r.questions.find((q) => q.id === id)).filter(Boolean);
  return r.questions.filter((q) => q.step === w.step && (q.adj || 0) === (r.adjusting?.n || 0));
}
function draft(r) { return S.drafts[r.id] || (S.drafts[r.id] = { answers: {}, by: '我', reply: '', note: '', goal: '' }); }
function waitPanel(r) {
  const d = draft(r), w = r.waiting, step = S.meta.steps.find((s) => s.id === w.step);
  if (w.kind === 'cross') {
    // 交叉審查的第二家失敗（T-014 R8）：主 AI 這一步的結果已存，選停用第二家或重試
    const who = label(r.input.cross?.agent);
    return `<div class="card wait"><h2>第二家（${esc(who)}）在「${esc(step?.label || w.step)}」失敗了</h2>
    <p class="hint">主 AI 這一步的結果已經存起來。額度或登入恢復後可以重試第二家（只重跑第二家）；或停用第二家，這一步改用主 AI 的結果繼續，之後都不再呼叫它。</p>
    <pre class="err-box">${esc(w.error || '')}</pre>
    <div class="go"><button id="w-cross-off">停用第二家，只用主 AI 繼續</button><button class="primary" id="w-cross-retry">重試第二家</button></div></div>`;
  }
  if (w.kind === 'review') return reviewWaitHtml(r, esc); // 第 5 步到上限沒過（T-024 R5）
  if (w.kind === 'continue') {
    const isPlan = w.step === 'plan';
    return `<div class="card wait"><h2>「${esc(step.label)}」完成了，看過${isPlan ? '文件' : ''}再繼續</h2>
    <p class="hint">${isPlan ? '企劃大綱在下面展開的卡片裡（最上方是流程缺陷，如果有）。沒問題就直接繼續，寫出規格會依大綱細分 AC 與切片、審查後直接寫檔；有問題把要改的寫在這裡：「繼續」會照補充細分（補充優先於大綱），「重跑」會以目前的大綱為底照補充修訂、再審一次。' : '產出在下面展開的卡片裡。要修正或補充就寫在這裡：「繼續」會把補充帶給之後的每一步；「重跑」會帶著補充重做這一步。'}</p>
    <textarea id="w-note" rows="3" placeholder="補充或修正（選填）">${esc(d.note)}</textarea>
    <div class="go"><button id="w-rerun">帶著補充重跑這一步</button><button class="primary" id="w-cont">繼續下一步 →</button></div></div>`;
  }
  const qs = waitQs(r);
  // 含新需求的調整（T-010 D20）：沿用題預先選好上次的答案（放進草稿，送出時照樣算作答）
  for (const q of qs) if (q.carried && !d.answers[q.id]) d.answers[q.id] = q.carried.choice ? { choice: q.carried.choice } : { choice: 'other', text: q.carried.text };
  const must = qs.filter(mustAnswer).length;
  const round = w.round || 1;
  const why = w.confirm ? '題目都問完了，都可以回頭、不擋，所以先照預設。開始寫草案前停一次：確認目標重述和下面每題的預設，要改就直接點選，沒問題就按「確認並繼續」。'
    : w.atLimit ? `已經追問到上限 ${w.limit} 輪，可能在繞圈。這一輪答完可以結束提問（沒答的照建議），或再追問 ${r.input.maxAskRounds || 8} 輪。`
    : r.adjusting ? `第 ${round} 輪：依你的調整「${r.adjusting.text.slice(0, 40)}」問的題；答完會依答案再追問，直到沒有要人決定的事。`
    : `第 ${round} 輪：${round === 1 ? '掃描時發現、要有權的人決定的事' : '依前面的答案追問的事'}。要人決定的事都在這一步問完，之後寫草案不會再問；答完會依答案再追問，直到沒有問題。`;
  const msg = w.step === 'ask' ? r.steps.ask.out?.message : '';
  return `<div class="card wait"><h2>需要你決定：${must} 題必答${qs.length - must ? `，${qs.length - must} 題可以照預設` : ''}</h2>
    <p class="hint">${esc(why)}點選項就好（也可以自己寫）。全部選好按「送出並繼續」，AI 會接著自動跑完。</p>
    ${msg ? msgBox(msg) : ''}
    ${r.steps.classify?.out?.goalRestated ? goalFieldHtml(d, esc) : ''}
    ${qs.map((q) => qCard(q, d)).join('')}
    <div class="field"><label for="w-by">回答者</label><input id="w-by" value="${esc(d.by)}" size="16"> <span class="hint">轉問別人時，填對方的名字或角色（例：企劃），會寫進決策紀錄</span></div>
    <div class="field"><label for="w-reply">對方回覆原文（選填）</label><textarea id="w-reply" rows="3" placeholder="把對方的回覆原文貼在這裡，會原封不動寫進決策紀錄">${esc(d.reply)}</textarea></div>
    <div class="go"><span class="hint" id="w-left"></span>${qs.some((q) => q.carried) ? '<button id="w-accept-prev" title="沿用題都照上次的答案">其餘全部照上次</button>' : ''}${w.confirm ? '<button class="primary" id="w-send">確認並繼續 →</button>' : w.atLimit
    ? `<button id="w-more" title="上限再加 ${r.input.maxAskRounds || 8} 輪，接著追問">送出並再追問 ${r.input.maxAskRounds || 8} 輪</button><button class="primary" id="w-end">送出並結束提問 →</button>`
    : '<button id="w-end" title="沒選的題照 AI 建議帶過、不再追問；必答題標「未確認」，寫進待辦的待確認">其餘照建議並結束提問</button><button class="primary" id="w-send">送出並繼續追問 →</button>'}</div></div>`;
}
function updateLeft(r) {
  const d = draft(r), qs = waitQs(r).filter(mustAnswer);
  const left = qs.filter((q) => { const a = d.answers[q.id]; return !(a && (a.choice !== 'other' || String(a.text || '').trim())); }).length;
  const el = $('#w-left');
  if (el) el.textContent = left ? `還有 ${left} 題要決定` : '';
  for (const b of [$('#w-send'), $('#w-more')]) if (b) b.disabled = left > 0;
}

function bindRun(r) {
  $$('.step > .sh', main).forEach((el) => el.onclick = () => {
    const card = el.parentElement, key = `${r.id}:${card.dataset.step}`;
    S.fold[key] = !card.classList.contains('fold'); card.classList.toggle('fold');
  });
  $$('[data-copy="msg"]', main).forEach((b) => b.onclick = () => copy(b.closest('.msgbox').querySelector('textarea').value, '已複製確認訊息'));
  $$('[data-copy-md]', main).forEach((b) => b.onclick = (e) => { e.stopPropagation(); copy(r.steps[b.dataset.copyMd].markdown, `已${b.textContent}`); });
  const cancel = $('#r-cancel');
  if (cancel) cancel.onclick = () => act('cancel');
  const rmv = $('#r-remove');
  if (rmv) rmv.onclick = () => removeRun(r);
  if (r.status === 'waiting') {
    const d = draft(r);
    if (r.waiting.kind === 'cross') {
      $('#w-cross-off').onclick = () => act('cross', { choice: 'off' });
      $('#w-cross-retry').onclick = () => act('cross', { choice: 'retry' });
    } else if (r.waiting.kind === 'review') {
      $('#w-note').oninput = (e) => { d.note = e.target.value; };
      $('#w-note').value = d.note;
      $('#w-review-again').onclick = () => act('review', { choice: 'again', note: d.note }, () => { d.note = ''; });
      $('#w-review-write').onclick = () => act('review', { choice: 'write' });
    } else if (r.waiting.kind === 'continue') {
      $('#w-note').oninput = (e) => { d.note = e.target.value; };
      $('#w-cont').onclick = () => act('continue', { note: d.note }, () => { d.note = ''; });
      $('#w-rerun').onclick = () => act('rerun', { step: r.waiting.step, note: d.note }, () => { d.note = ''; });
    } else {
      bindQCards(main, d, () => updateLeft(r)); // 題目卡在 qcard.js（和需求問答面板版共用）
      $('#w-by').oninput = (e) => { d.by = e.target.value; };
      $('#w-reply').oninput = (e) => { d.reply = e.target.value; };
      const wg = $('#w-goal'); if (wg) wg.oninput = (e) => { d.goal = e.target.value; };
      const send = $('#w-send');
      if (send) send.onclick = () => act('answer', answerBody(d), () => { delete S.drafts[r.id]; });
      const end = $('#w-end');
      if (end) end.onclick = () => act('answer', { ...answerBody(d), endAsk: true }, () => { delete S.drafts[r.id]; });
      const more = $('#w-more');
      if (more) more.onclick = () => act('answer', { ...answerBody(d), more: true }, () => { delete S.drafts[r.id]; });
      const prev = $('#w-accept-prev');
      if (prev) prev.onclick = () => act('answer', { ...answerBody(d), acceptPrev: true }, () => { delete S.drafts[r.id]; });
      updateLeft(r);
    }
  }
  const gfix = $('#g-fix');
  if (gfix) gfix.onclick = async () => {
    const t = await ask(goalAskOpts(r));
    if (t === null || !String(t).trim()) return;
    act('goal', { text: t }, () => toast(GOAL_TOAST));
  };
  const retry = $('#e-retry');
  if (retry) retry.onclick = () => act('rerun', {});
  const abandon = $('#e-abandon');
  if (abandon) abandon.onclick = () => act('cancel');
  const of = $('#o-file'); if (of) of.onclick = () => act('open', { what: 'file' }, null, false);
  const od = $('#o-folder'); if (od) od.onclick = () => act('open', { what: 'folder' }, null, false);
  const orp = $('#o-report'); if (orp) orp.onclick = () => act('open', { what: 'report' }, null, false);
  const oc = $('#o-copy'); if (oc) oc.onclick = () => copy(r.steps.spec.markdown, '已複製 Markdown');
  const op = $('#o-prompt'); if (op) op.onclick = () => copy(devPrompt(r, S.meta), '已複製開發指示');
  const adjText = $('#o-adj-text'), adjBtn = $('#o-adjust');
  if (adjText) {
    adjText.oninput = () => { draft(r).adjust = adjText.value; adjBtn.disabled = panelLocks(r).adjust || !adjText.value.trim(); };
    adjBtn.onclick = () => act('adjust', { text: adjText.value, full: !!$('#o-adj-full')?.checked }, () => { draft(r).adjust = ''; });
  }
  // 重審（T-027 R9、R11、R13）：兩個都是 0 直接只換基準；影響路徑 0、全部 >0 先讓人選；影響路徑有 commit 叫 AI 判讀。
  // 判讀狀態的切換靠 ws 推播重畫面板；照判讀修訂／整份重跑呼叫 rebase-revise／rebase-rerun（S6／S7 接上路由）
  const rebaseOnly = () => act('rebase-only', {}, () => { delete S.choosing[r.id]; toast('已換成新的基準 commit（版本不變）'); });
  const judge = () => act('rebase-judge', {}, () => { delete S.choosing[r.id]; });
  const orb = $('#o-rebase'); if (orb) orb.onclick = () => {
    const c = rebaseClick(driftOf(r));
    if (c.choosing) { S.choosing[r.id] = true; renderRun(); }
    else if (c.call === 'rebase-only') rebaseOnly();
    else if (c.call === 'rebase-judge') judge();
  };
  const oro = $('#o-rebase-only'); if (oro) oro.onclick = rebaseOnly;
  const orj = $('#o-rebase-judge'); if (orj) orj.onclick = judge;
  const ort = $('#o-rebase-retry'); if (ort) ort.onclick = judge;
  const orc = $('#o-rebase-cancel'); if (orc) orc.onclick = () => act('rebase-cancel', {}, () => toast('已取消判讀'));
  const orv = $('#o-rebase-revise'); if (orv) orv.onclick = () => act('rebase-revise');
  const orr = $('#o-rebase-rerun'); if (orr) orr.onclick = () => act('rebase-rerun');
  if (r.status === 'done') loadSinceJudge(r);
  const owb = $('#o-writeback'); if (owb) owb.onclick = () => act('writeback', {}, () => { S.gaps[r.id] = 0; toast('已寫回 spec 並升版'); });
  const odev = $('#o-dev'); if (odev) odev.onclick = () => {
    // 記成開發中（不等結果；失敗只提示，對話照開）
    call('POST', `/api/spec/runs/${r.id}/dev`).catch((e) => toast(e.message, { err: true }));
    L?.close(); openNewConversation({ cwd: r.input.project, prefill: devPrompt(r, S.meta) });
  };
  const oauto = $('#o-auto-dev'); if (oauto) oauto.onclick = () => {
    // 全自動開發：同一支 /dev 記成開發中，第一句換成全自動版的指示
    call('POST', `/api/spec/runs/${r.id}/dev`).catch((e) => toast(e.message, { err: true }));
    L?.close(); openNewConversation({ cwd: r.input.project, prefill: autoDevPrompt(r, S.meta) });
  };
}
// 移除紀錄（搬進 cc-client/spec/trash/，不真的刪）；有輸出的 spec 檔時再問要不要一起移走
async function removeRun(r) {
  if (!(await confirmBox(`移除 ${r.input.ticketId} 這筆紀錄？（會搬進 ${S.meta.dir}\\trash\\，需要時可以救回）`, { title: '移除紀錄', danger: true, ok: '移除' }))) return;
  const withFile = !!r.result?.file && (await confirmBox(`也把專案裡的 spec 檔一起移走嗎？\n${r.result.file}\n\n一起移走後，新 ticket 可以重用這個編號。`, { title: '輸出的 spec 檔', ok: '一起移走', cancel: '保留檔案' }));
  try {
    await call('POST', `/api/spec/runs/${r.id}/remove`, { withFile });
    S.runs = S.runs.filter((x) => x.id !== r.id);
    renderNew(); renderList();
    toast(withFile ? '已移除紀錄和 spec 檔' : '已移除紀錄');
  } catch (e) { toast(e.message, { err: true }); }
}
async function act(action, body = {}, after, update = true) {
  const r = S.cur;
  try {
    const res = await call('POST', `/api/spec/runs/${r.id}/${action}`, body);
    if (after) after();
    if (update && res.run) { S.cur = res.run; upsert(summaryOf(res.run)); renderRun(); renderList(); main.scrollTop = 0; }
  } catch (e) { toast(e.message, { err: true }); }
}

function errorPanel(r) {
  const s = S.meta.steps.find((x) => ['error', 'cancelled'].includes(r.steps[x.id].status));
  const msg = r.error || r.steps[s?.id]?.error || '';
  // 只有 runner 判定是登入問題（core/agents/claude/runner.js 的「尚未登入或登入已過期」）才叫使用者重新登入
  const login = /尚未登入|登入已過期/.test(msg) ? '先在終端機執行 <code>claude auth login</code>，再按重試。' : '';
  return `<div class="card wait"><h2>流程停在「${esc(s?.label || '—')}」</h2><div class="err-box">${esc(msg || '已取消')}</div>
    <p class="hint">${login}重試只會重跑這一步和之後的步驟，前面的結果會保留。</p>
    <div class="go">${r.adjusting ? '<button id="e-abandon">放棄調整</button>' : ''}<button class="primary" id="e-retry">重試這一步</button></div></div>`;
}
function rel(r) { const f = r.result.file, p = r.input.project; return f.startsWith(p) ? f.slice(p.length + 1).replace(/\\/g, '/') : f; }
// ISSUES.md 真的有這筆 ticket 才叫 Claude 寫進去（「接續與待辦」插件關著、或編號不合格式時沒有那一行）
// ── 子系統：工具鏈（toolchain）：開發指示 devPrompt／autoDevPrompt（路徑由 /api/spec/meta 給；函式不引用外部常數）──
function devPrompt(r, meta) {
  const id = r.input.ticketId, row = r.result?.issue?.id ? `ISSUES.md 裡 ${id} 那一行` : '';
  const gap = row ? `，同時寫進${row}的「待確認」區塊（方案寫成句尾括號裡的「A …／B …」選項，有推薦就在括號後接「預設：代號｜理由：一句話」）並把狀態改成 [?]` : '';
  // 驗證題規則與 core/spec/flow/render.js 追溯鏈段落同一套（rules.test.js 鎖關鍵字串）
  const rule = '（硬性格式：一題只放一個 AC，相關基準線寫進該題的預期；題目行寫「ACx.y 一句白話」、不放步驟，底下縮排一層寫子行「- 前置：」（可省略）、「- 步驟 1：」…「- 步驟 n：」（一行一個動作）、「- 預期 1：」…「- 預期 n：」（從 1 連續編號，只有一行也寫「預期 1」）；做完就能看到某個預期的那一步句尾加「（驗證預期 1）」（一步驗多個寫「（驗證預期 1、2）」，準備動作不標），每個預期都要有步驟驗證；每一子行的內文不超過 80 字（只算標籤後的內文，不含句尾選項、「（驗證預期 n）」和「→ 答案」）；（符合／不符合／沒測到）放在最後一行預期的句尾；AI 自己驗證通過的題，在選項括號後面直接接「→ 符合（AI 自驗：證據檔相對路徑）」，待辦清單會收成已回覆、不算在要人回覆的題數裡，人要推翻時按改答案；AI 驗不了的才留空等人回覆）';
  const test = row ? `寫成${row}的待確認${rule}` : `在回覆裡逐題列出${rule}`;
  // 證據規則與 core/spec/flow/render.js「證據、TDD 與回顧」段落同一套（rules.test.js 鎖關鍵字串）
  const ev = `每個切片做完回報時，每個 AC 都要附證據路徑，不能只說做完了：證據存在 docs/specs/${id}_evidence/ 並 commit（docs/specs 被 .gitignore 忽略的專案只留本機、不 commit）；畫面類附實際結果的截圖或影片，優先順序是單張截圖＞連續截圖＞影片（需要連續動作時才用連續截圖），非畫面類把測試輸出或指令輸出存成文字檔；不是靠自動測試驗證的 AC（實機、人工、AI 自驗、線上實測），不論是不是畫面類，一律要擷取證據圖片：畫面類截實際結果，非畫面類截操作當下的畫面、log 或工具輸出，只有文字紀錄不算有證據；人實測的題，AI 能自己重現（例如 adb、雙 Editor）就自己擷取，不能的請人回覆時附圖，圖存進證據資料夾才算符合；所有證據一律用低解析度、可以破壞性壓縮的格式（jpg／webp），能看清即可，工具只能產出 png 時也接受 png，單檔一律 ≤ 2 MB；拿證據、壓縮和清理空間的方法照專案 CLAUDE.md 的宣告，專案沒有宣告拿證據的方法時，畫面類用低解析度截圖、非畫面類存測試輸出，並在回報時問我要不要補宣告；截圖先存進 docs/specs/${id}_evidence/（或從暫存資料夾搬進去）再用 Read 看圖核對；證據資料夾不會列進資訊欄的相關筆記，報告 html 會自動列出。`;
  const tdd = '所有程式碼一律 TDD：先寫會失敗的測試、跑出紅燈，再實作到綠燈；紅燈的測試輸出存進證據。';
  const pf = '每個切片開工前先做開工前檢查（照 spec 的「開工前檢查」段落）：git log <基準 commit>..HEAD -- <影響路徑>、git status --porcelain（含未追蹤檔）、git worktree list，再對其他每個 worktree 跑 git -C <worktree> status --porcelain 和 git log <基準 commit>..<該分支> --name-only -- <影響路徑>；指令跑失敗或路徑看起來不對時，以影響地圖的「碰到的地方」為準重新組路徑再跑，不能當成檢查通過。';
  // T-029 R11：只多這一句（D10：一般開發不全面改用工具）；其餘句子與基準 73f8f0b 逐字相同（rules.test.js AC11.3）
  const pfTool = `也可以跑 node "${meta?.preflightCli || '<工作台安裝目錄>/v2/core/spec/preflight-cli.js'}" ${rel(r)} 做開工前檢查（結束碼 0 通過、2 有重疊）。`;
  // T-010 R6：重疊判定與 worktree 估成本，和 core/spec/flow/render.js、autoDevPrompt 同一套（rules.test.js 鎖字串）
  const overlap = '只有影響地圖「碰到的地方」路徑底下的未 commit／未追蹤檔才算重疊；其他未追蹤檔（例如要匯入的來源素材）只列出來、不擋。影響範圍有未 commit 的修改，或其他 worktree 的 git -C status 或 git log --name-only 碰到影響路徑時，在改任何檔案之前停下回報重疊的檔案，附三個建議：等、改到 worktree、先做不重疊的切片，由我決定。開 worktree 前先跑 git status --porcelain --ignored，估要複製的未追蹤或被忽略資料夾（例如 Unity 的 Library）和要不要開第二個 Editor，停下回報時附上估的 worktree 成本。';
  const retro = `最後一個切片做完時，寫回顧文件 docs/specs/${id}_回顧.md 並 commit（docs/specs 被 .gitignore 忽略的專案只留本機、不 commit），分五段：困難與解法、重試過的方法、踩過的坑、自行修復紀錄、流程優化建議（寫成可以拿來改規則或流程的具體建議）。最後一個切片做完時，列出開發過程留下的暫時檔（臨時腳本、暫存資料、未 commit 的實驗檔），提示使用者移除，不要自己刪；AC 測試和 _evidence 保留。`; // T-010 R7：暫時檔提示和 core/spec/flow/render.js 同一句
  const self = '截圖前先照驗證題的步驟自己驗證預期（非畫面類先跑驗證題的指令或測試確認輸出），截圖後用 Read 看圖，逐條對照預期；不符合就自己回頭找問題修，最多自己修 3 次，每次的假設、改法和結果都寫進回顧文件的自行修復紀錄；3 次還不符合就停下回報，附最後一張證據和每次修復的紀錄。不符合的原因是 spec 缺口時，spec 缺口不修，照缺口規則處理。';
  // 結案規則和 core/spec/flow/render.js「規格缺口回報」段落、autoDevPrompt 同一套（rules.test.js 鎖字串）
  const close = row ? `全部切片做完、以及之後每次人回覆實測題後，都要檢查能不能結案：每條 AC 都符合、要人實測的題也都回覆「符合」時，把${row}改成 [x]，行尾補「｜結論：一句話」（寫 AC 符合數和每個缺口怎麼定案，例如「4 個缺口都照預設 A」）。缺口題不擋結案：人回覆過的照答案，沒回覆的（含已自動套用的）照預設定案，沒有預設的才要等人回覆；人事後要推翻時再把那一行改回 [?]。還有要人實測或不符合的題時維持 [?]，下一步只寫要回覆的那幾題（例如「實測後回覆第 5、6 題」），照預設定案的缺口不算在要回覆的題數裡。改成 [x] 的那一輪結束時，Stop hook 會檢查證據鏈（每條 AC 都有帶標記的 commit、報告每條 AC 都有卡片、報告引用的證據檔都在而且已 commit、回顧文件已寫、spec 相關檔沒有未 commit 的修改），不完整會擋下並列出缺什麼，補齊再結案。` : '';
  // CC-95 ①：報告 html 由工作台指令從切片 JSON 組出（core/spec/report/report.js），子代理不手寫 html、不截圖核對版面；指令路徑由伺服器執行期給（/api/spec/meta 的 reportCli）
  const rcli = meta?.reportCli || '<工作台安裝目錄>/v2/core/spec/report-cli.js';
  // CC-141：證據只留本機時每片一筆、不在 main 上 commit、收尾產 PR 草稿；和 core/spec/flow/render.js 同一套（rules.test.js 鎖關鍵字串）
  const prCli = meta?.prCli || '<工作台安裝目錄>/v2/core/spec/pr-cli.js';
  const flow = `docs/specs 被 .gitignore 忽略的專案證據只留本機：每片只有程式那一筆（commit-cli 的 --part docs 會自動略過），證據、報告和回顧文件都不 commit。不在 main（遠端預設分支）上 commit：開工前檢查在 main 上會自動切到 feat/${id} 分支；全部切片做完後跑 node "${prCli}" ${rel(r)} 產 PR 標題與描述草稿（docs/specs/${id}_PR.md），回報時附上草稿路徑，push 與開 PR 由人執行。`;
  const report = `每個切片做完就把結果寫成 docs/specs/${id}_evidence/slices/S<n>.json（一片一份，切片拆給多個子代理時用 S4a、S4b），再跑 node "${rcli}" docs/specs/${id}_報告.html，由工作台組出 docs/specs/${id}_報告.html，JSON 和組出的報告跟著該切片的 commit 一起提交；不要手寫或手改報告 html，要改內容就改 JSON 再跑一次指令。指令會列出資料問題（AC 不在 spec 裡、證據檔不存在、不是靠自動測試驗證的 AC 判定符合卻沒有證據圖片、JSON 壞掉）並以結束碼 1 結束，修好再跑到沒有問題為止。報告版面由程式固定，不用截圖核對：單一 html 檔、不連外部資源、四個分頁（總覽、驗收條件、實測題對照、附錄），每條 AC 一張左邊文字、右邊證據的卡片，附搜尋、篩選、只看待判定、細讀模式、點圖放大、淺色／深色切換；卡片外層帶 data-ac、data-verdict、data-q，Stop hook 用它比對待辦有沒有填答案；題號、commit、實測題狀態由指令從 ISSUES.md 和 git log 讀，不寫進 JSON，沒寫的欄位顯示「無」。切片 JSON 的欄位：slice（S1）、title、status（done 完成／partial 做了一部分／blocked 卡住）、group（user 使用者看得到的改變／internal 內部與營運／gate 實測、閘門與發版）、summary（一句白話）、model（選的模型和一句理由）；acs 每條 AC 一筆：id、verdict（pass 符合／fail 不符合／wait 待實測或待人執行／na 不適用）、mode（auto 自動測試／manual 不是靠自動測試驗證的）、plain（一句白話，重點文字用 {v:數值或輸出}、{e:畫面元素}、{k:關鍵條件} 標，程式名用反引號）、tests（測試名）、evidence（證據檔，相對 ${id}_evidence/；mode 是 manual 時判定符合至少要一張 jpg／png／webp）、red、green（紅燈、綠燈的測試輸出檔）、detail（驗證步驟、預期與輸出摘錄）、waitFor（wait 時要人做的事）；另有 decisions（自動套用的決策：gap、q 題號、ac、text、why、revert）、selfRepairs（自行修復紀錄：ac、hypothesis、change、result）、baseline（這片補列的基準行為：title、text、verify）、handoff（交接：files［path、symbols］、publicMembers、notes 下一片注意事項）、tempFiles（暫時檔）。全部切片做完時再寫 slices/final.json：brief（報告第一頁「成果摘要」，看完這頁就知道這份 spec 為什麼做、做了什麼、有什麼結果：why 1–3 句的陣列，說這份 spec 要解決什麼需求或問題：原本哪裡不好或缺什麼、誰需要、為什麼現在做（取自 spec 的收件與目標，不抄原文）；headline 一句話說這次帶來什麼改變；items 3–6 條 { tag, text }，tag 是 新功能／改進／修正／底層，text 用「以前…，現在…」或「新增…，可以…」一句說完；result 1–3 句的陣列，說結果：做完了沒有、實際效果（有前後對比的數字就寫，例如快了多少）、還有什麼要使用者做或還沒好；next 0–3 句的陣列，說這次刻意不做、留到之後的事和接下來的計畫，沒有就省略。寫給沒參與開發的人看，從使用者看得到的變化寫起，純內部改動合併成一條底層；不寫 AC、切片的編號與數量、檔名、測試數字和開發過程）、conclusion（一句白話總結）、done、notDone、watch（已完成／還沒結束／要留意，一項一句）、fullTest（cmd、pass、fail、log 完整測試輸出檔）、humanSteps（要人執行的發版步驟）、retro（回顧建議）、worktree、overlap、notes、evidence、tempFiles，寫完再跑一次指令。`;
  return `請照 ${rel(r)} 開發 ${id}：一次做一個切片，從 S1 開始，照「擋住關係」的順序。${pf}${pfTool}${overlap}每筆 commit 標題寫「<類型>(<範圍>): [S<n>] 短說明」（30 字內），「為什麼」寫在內文、內文結尾帶 [${id} AC…]；commit 以切片為單位、每個切片兩筆：先一筆程式＋測試（feat／fix／test），再一筆該切片的證據、切片 JSON 和報告更新（docs，標題寫「[S<n>] 證據與報告 [${id} AC…]」，AC 標記接在標題尾端）；只有文件的切片一筆就好；切片太大要拆時照「同一個動作」拆（同一種改法改了多個檔是一筆），不照檔案拆；報告和證據的補修不單獨 commit，併進它所屬的那一筆；回顧文件和最終報告是收尾的一筆；驗收後同一輪回饋的修正併成一筆。${flow}每條 AC 都要有對應的測試或驗證證據。${tdd}${ev}${self}${report}${retro}${close}遇到 spec 沒寫的事不要自己補，照 spec 裡「規格缺口回報」的格式回報${gap}，先做不受影響的切片；就算是為了守住基準線、或看起來很小的順手修正，只要 spec 沒寫就不准先改，一律先回報。舊行為基準線列的行為必須維持不變。回報進度或請我驗證時，每個 AC 編號都要附一句它在驗什麼，不能只列編號；要我自己實測的 AC，${test}。`;
}
// 全自動開發的指示（T-006）：共用句子和 devPrompt 各寫一份（rules.test.js 抽函式原始碼單獨執行，不能引用函式外的東西），
// 靠 rules.test.js 的關鍵字串清單保持同一套。整份不得出現「停下回報」。
function autoDevPrompt(r, meta) {
  const id = r.input.ticketId, row = r.result?.issue?.id ? `ISSUES.md 裡 ${id} 那一行` : '';
  const gap = row ? `，同時寫進${row}的「待確認」區塊（方案寫成句尾括號裡的「A …／B …」選項，有推薦就在括號後接「預設：代號｜理由：一句話」）並把狀態改成 [?]` : '';
  const rule = '（硬性格式：一題只放一個 AC，相關基準線寫進該題的預期；題目行寫「ACx.y 一句白話」、不放步驟，底下縮排一層寫子行「- 前置：」（可省略）、「- 步驟 1：」…「- 步驟 n：」（一行一個動作）、「- 預期 1：」…「- 預期 n：」（從 1 連續編號，只有一行也寫「預期 1」）；做完就能看到某個預期的那一步句尾加「（驗證預期 1）」（一步驗多個寫「（驗證預期 1、2）」，準備動作不標），每個預期都要有步驟驗證；每一子行的內文不超過 80 字（只算標籤後的內文，不含句尾選項、「（驗證預期 n）」和「→ 答案」）；（符合／不符合／沒測到）放在最後一行預期的句尾；AI 自己驗證通過的題，在選項括號後面直接接「→ 符合（AI 自驗：證據檔相對路徑）」，待辦清單會收成已回覆、不算在要人回覆的題數裡，人要推翻時按改答案；AI 驗不了的才留空等人回覆）';
  const ev = `每個切片做完回報時，每個 AC 都要附證據路徑，不能只說做完了：證據存在 docs/specs/${id}_evidence/ 並 commit（docs/specs 被 .gitignore 忽略的專案只留本機、不 commit）；畫面類附實際結果的截圖或影片，優先順序是單張截圖＞連續截圖＞影片（需要連續動作時才用連續截圖），非畫面類把測試輸出或指令輸出存成文字檔；不是靠自動測試驗證的 AC（實機、人工、AI 自驗、線上實測），不論是不是畫面類，一律要擷取證據圖片：畫面類截實際結果，非畫面類截操作當下的畫面、log 或工具輸出，只有文字紀錄不算有證據；人實測的題，AI 能自己重現（例如 adb、雙 Editor）就自己擷取，不能的請人回覆時附圖，圖存進證據資料夾才算符合；所有證據一律用低解析度、可以破壞性壓縮的格式（jpg／webp），能看清即可，工具只能產出 png 時也接受 png，單檔一律 ≤ 2 MB；拿證據、壓縮和清理空間的方法照專案 CLAUDE.md 的宣告，專案沒有宣告拿證據的方法時，畫面類用低解析度截圖、非畫面類存測試輸出，並把這件事寫進最終報告；截圖先存進 docs/specs/${id}_evidence/（或從暫存資料夾搬進去）再用 Read 看圖核對；證據資料夾不會列進資訊欄的相關筆記，報告 html 會自動列出。Unity 專案的畫面類不照上句，改照拍照句用工作台執行器。`;
  const tdd = '所有程式碼一律 TDD：先寫會失敗的測試、跑出紅燈，再實作到綠燈；紅燈的測試輸出存進證據。';
  const pf = '每個切片開工前先做開工前檢查（照 spec 的「開工前檢查」段落）：git log <基準 commit>..HEAD -- <影響路徑>、git status --porcelain（含未追蹤檔）、git worktree list，再對其他每個 worktree 跑 git -C <worktree> status --porcelain 和 git log <基準 commit>..<該分支> --name-only -- <影響路徑>；指令跑失敗或路徑看起來不對時，以影響地圖的「碰到的地方」為準重新組路徑再跑，不能當成檢查通過。';
  // T-029 R11：開工前檢查、證據、待確認題、commit 改照派工卡的工具；舊的 git 指令句留在其他結束碼的退路裡（鎖字串照舊）；
  // 路徑由伺服器執行期給（/api/spec/meta 的 preflightCli），函式不能引用外部常數（rules.test.js 單獨抽出執行）
  const pcli = meta?.preflightCli || '<工作台安裝目錄>/v2/core/spec/preflight-cli.js';
  const pfTool = `每個切片開工前先做開工前檢查，照派工卡的工具：在 repo 根跑 node "${pcli}" ${rel(r)}（派工卡「工具呼叫方式」第一行也有這個指令），照結束碼處理。結束碼 0（輸出「通過」）：檢查通過，不必再跑手動 git 指令。結束碼 2（輸出「重疊：」加檔名）：先看列出的檔是否全部是本片切片 JSON 的 handoff.files 或證據路徑；是就當成上次中斷留下的、直接接續；不是或判不出時，照下面的重疊句處理（只算影響地圖路徑底下的檔，重疊就改到 worktree，不能當成通過）。任何情況都不准 stash、checkout、reset。其他結束碼：才退回 spec 的「開工前檢查」段落手動跑 git 指令，這時要用影響地圖的全部路徑，不能只用 spec 段落截成 8 條的那幾條；連 spec 都讀不到時不能當成通過，要改到新的 worktree 做。手動的 git 指令如下。`;
  const tools = '紅燈和綠燈的證據照派工卡的工具，用 evidence-cli 跑測試並存檔；規格缺口的待確認題用 ask-cli 加進 ISSUES.md、改狀態也用它；切片 JSON 照派工卡的「切片 JSON 骨架」寫；最後用 commit-cli 做切片 commit，每片兩筆：先 --part code 程式＋測試，再 --part docs 證據與報告（docs/specs 被 .gitignore 忽略時工具自動略過這筆；短標題用 --title、「為什麼」用 --why 帶入）；寫完報告後可跑 finish-cli 先自查收尾條件。工具的絕對路徑與參數都寫在派工卡的「工具呼叫方式」。';
  const retro = `最後一個切片做完時，寫回顧文件 docs/specs/${id}_回顧.md 並 commit（docs/specs 被 .gitignore 忽略的專案只留本機、不 commit），分五段：困難與解法、重試過的方法、踩過的坑、自行修復紀錄、流程優化建議（寫成可以拿來改規則或流程的具體建議）。最後一個切片做完時，列出開發過程留下的暫時檔（臨時腳本、暫存資料、未 commit 的實驗檔），提示使用者移除，不要自己刪；AC 測試和 _evidence 保留。`; // T-010 R7：暫時檔提示和 core/spec/flow/render.js 同一句
  // 證據圖由開發子代理負責、不經主對話（CC-89）：有固定拍照工具時自己跑一次指令，沒有時自己照專案的截圖方式拍（CC-95 A：
  // 子代理不能再開子代理，切片子代理 cc-slice 也沒有 Agent 工具；主對話派拍照子代理的 B 每切片多 2～3 次主對話呼叫，已排除）
  // T-030 R12：Unity 分支插在原句前，原句逐字保留當作其他專案的分支；路徑照 meta?.shotUnityCli || 預留路徑（函式不能引用外部常數）
  const scli = meta?.shotUnityCli || '<工作台安裝目錄>/v2/core/spec/shot-unity-cli.js';
  const unity = `Unity 專案（專案根有 ProjectSettings/ProjectVersion.txt）且專案 CLAUDE.md 沒有宣告固定的拍照工具時，開發子代理把要拍的 AC 寫成拍照清單，跑 node "${scli}" ${id} <清單路徑> 一次拍完；執行器失敗就退回自己拍，並記成缺口。以下原句只適用非 Unity 專案。`;
  const self = unity + '開發子代理用測試、指令或 DOM／版面量測照驗證題的步驟確認預期。證據截圖也由開發子代理負責，不經主對話：專案宣告了固定的拍照工具（一份拍照清單＋一個指令）時，開發子代理把要拍的 AC 寫成那份清單，自己跑一次指令拿圖和量測報告，報告裡的不符合照樣算不符合；沒有固定工具時，開發子代理自己照專案的截圖方式一次拍完這個切片要拍的 AC（子代理不能再開子代理），回報只寫「AC｜圖片路徑｜每條預期符合或不符合＋看到什麼」，不回傳圖片本身。截圖前先照驗證題的步驟自己驗證預期（非畫面類先跑驗證題的指令或測試確認輸出），截圖後用 Read 看圖，逐條對照預期。不符合就由開發子代理在原上下文修、重拍，最多自己修 3 次，每次的假設、改法和結果都寫進切片 JSON 的 selfRepairs，收尾時寫進回顧文件和最終報告的自行修復紀錄；3 次還不符合就把那題標「不符合」、附最後一張證據，繼續做其他切片。不符合的原因是 spec 缺口時，spec 缺口不修，照缺口規則處理。';
  // 全自動專屬：重疊改到 worktree、非 git 跳過、缺口自動套用（D7、D10、D11、D21、D24）
  const overlap = '開工前檢查發現重疊（影響範圍有未 commit 的修改，或其他 worktree 的 git -C status 或 git log --name-only 碰到影響路徑）時不停，改到新的 worktree 做：用 git worktree add 開新分支，把 spec 檔複製進 worktree 後 commit；證據和回顧文件放在 worktree 分支，ISSUES.md 的待確認寫回主工作目錄；做完保留 worktree 和分支，不合併、不 push，最終報告列出 worktree 路徑、分支名和建議的合併指令，並註明證據和回顧文件在那個分支上。非 git 專案跳過重疊檢查、不停，也不開 worktree，最終報告標「沒有做重疊檢查」。只有影響地圖「碰到的地方」路徑底下的未 commit／未追蹤檔才算重疊；其他未追蹤檔（例如要匯入的來源素材）只列出來、不擋。開 worktree 前先跑 git status --porcelain --ignored，估要複製的未追蹤或被忽略資料夾（例如 Unity 的 Library）和要不要開第二個 Editor；需要複製未追蹤或被忽略的資料夾才能在 worktree 開工時，不開 worktree，改在主工作目錄先做不重疊的切片；做完不重疊的切片後再跑一次開工前檢查；還重疊的切片不做，列進最終報告。';
  const autoGap = row ? '全自動模式照樣改成 [?]，但在那一題的句尾寫「預設：代號｜理由：一句話｜已自動套用」（不要寫「→」），缺口照推薦方案自動套用，在原切片繼續做；人要推翻時照常接「→ 選了什麼」。缺口和自動套用的建議寫進最終報告。' : '全自動模式不停：缺口照推薦方案自動套用，在原切片繼續做，缺口和自動套用的建議寫進最終報告。';
  const verify = row ? `，同時寫成${row}的待確認${rule}` : rule;
  const close = row ? `全部切片做完、以及之後每次人回覆實測題後，都要檢查能不能結案：每條 AC 都符合、要人實測的題也都回覆「符合」時，把${row}改成 [x]，行尾補「｜結論：一句話」（寫 AC 符合數和每個缺口怎麼定案，例如「4 個缺口都照預設 A」）。缺口題不擋結案：人回覆過的照答案，沒回覆的（含已自動套用的）照預設定案，沒有預設的才要等人回覆；人事後要推翻時再把那一行改回 [?]。還有要人實測或不符合的題時維持 [?]，下一步只寫要回覆的那幾題（例如「實測後回覆第 5、6 題」），照預設定案的缺口不算在要回覆的題數裡。改成 [x] 的那一輪結束時，Stop hook 會檢查證據鏈（每條 AC 都有帶標記的 commit、報告每條 AC 都有卡片、報告引用的證據檔都在而且已 commit、回顧文件已寫、spec 相關檔沒有未 commit 的修改），不完整會擋下並列出缺什麼，補齊再結案。` : '';
  const report = '全部切片做完時輸出最終報告，依序寫：1. 每個 AC 一題完整驗證步驟（照上面的硬性格式），每題附「證據：」路徑；2. 「自動套用的決策」清單（缺口、套用的方案、套在哪裡），沒有就寫「自動套用的決策：無」；3. 「自行修復紀錄」（每次的假設、改法和結果）；4. worktree 路徑與分支（含建議的合併指令），沒用 worktree 就寫「worktree：無」；5. 有沒有做重疊檢查，非 git 專案或跳過時標「沒有做重疊檢查」；有重疊時列出重疊的檔案、估的成本和沒做的切片；6. 「暫時檔清單」（開發過程留下、要使用者移除的暫時檔），沒有就寫「暫時檔：無」。';
  // CC-95 ①：報告 html 由工作台指令從切片 JSON 組出（core/spec/report/report.js），子代理不手寫 html、不截圖核對版面；指令路徑由伺服器執行期給（/api/spec/meta 的 reportCli）
  const rcli = meta?.reportCli || '<工作台安裝目錄>/v2/core/spec/report-cli.js';
  // CC-141：證據只留本機時每片一筆、不在 main 上 commit、收尾產 PR 草稿；和 core/spec/flow/render.js 同一套（rules.test.js 鎖關鍵字串）
  const prCli = meta?.prCli || '<工作台安裝目錄>/v2/core/spec/pr-cli.js';
  const flow = `docs/specs 被 .gitignore 忽略的專案證據只留本機：每片只有程式那一筆（commit-cli 的 --part docs 會自動略過），證據、報告和回顧文件都不 commit。不在 main（遠端預設分支）上 commit：開工前檢查在 main 上會自動切到 feat/${id} 分支；全部切片做完後跑 node "${prCli}" ${rel(r)} 產 PR 標題與描述草稿（docs/specs/${id}_PR.md），回報時附上草稿路徑，push 與開 PR 由人執行。`;
  const json = `每個切片做完就把結果寫成 docs/specs/${id}_evidence/slices/S<n>.json（一片一份，切片拆給多個子代理時用 S4a、S4b），再跑 node "${rcli}" docs/specs/${id}_報告.html，由工作台組出 docs/specs/${id}_報告.html，JSON 和組出的報告跟著該切片的 commit 一起提交；不要手寫或手改報告 html，要改內容就改 JSON 再跑一次指令。指令會列出資料問題（AC 不在 spec 裡、證據檔不存在、不是靠自動測試驗證的 AC 判定符合卻沒有證據圖片、JSON 壞掉）並以結束碼 1 結束，修好再跑到沒有問題為止。報告版面由程式固定，不用截圖核對：單一 html 檔、不連外部資源、四個分頁（總覽、驗收條件、實測題對照、附錄），每條 AC 一張左邊文字、右邊證據的卡片，附搜尋、篩選、只看待判定、細讀模式、點圖放大、淺色／深色切換；卡片外層帶 data-ac、data-verdict、data-q，Stop hook 用它比對待辦有沒有填答案；題號、commit、實測題狀態由指令從 ISSUES.md 和 git log 讀，不寫進 JSON，沒寫的欄位顯示「無」。切片 JSON 的欄位：slice（S1）、title、status（done 完成／partial 做了一部分／blocked 卡住）、group（user 使用者看得到的改變／internal 內部與營運／gate 實測、閘門與發版）、summary（一句白話）、model（選的模型和一句理由）；acs 每條 AC 一筆：id、verdict（pass 符合／fail 不符合／wait 待實測或待人執行／na 不適用）、mode（auto 自動測試／manual 不是靠自動測試驗證的）、plain（一句白話，重點文字用 {v:數值或輸出}、{e:畫面元素}、{k:關鍵條件} 標，程式名用反引號）、tests（測試名）、evidence（證據檔，相對 ${id}_evidence/；mode 是 manual 時判定符合至少要一張 jpg／png／webp）、red、green（紅燈、綠燈的測試輸出檔）、detail（驗證步驟、預期與輸出摘錄）、waitFor（wait 時要人做的事）；另有 decisions（自動套用的決策：gap、q 題號、ac、text、why、revert）、selfRepairs（自行修復紀錄：ac、hypothesis、change、result）、baseline（這片補列的基準行為：title、text、verify）、handoff（交接：files［path、symbols］、publicMembers、notes 下一片注意事項）、tempFiles（暫時檔）。全部切片做完時再寫 slices/final.json：brief（報告第一頁「成果摘要」，看完這頁就知道這份 spec 為什麼做、做了什麼、有什麼結果：why 1–3 句的陣列，說這份 spec 要解決什麼需求或問題：原本哪裡不好或缺什麼、誰需要、為什麼現在做（取自 spec 的收件與目標，不抄原文）；headline 一句話說這次帶來什麼改變；items 3–6 條 { tag, text }，tag 是 新功能／改進／修正／底層，text 用「以前…，現在…」或「新增…，可以…」一句說完；result 1–3 句的陣列，說結果：做完了沒有、實際效果（有前後對比的數字就寫，例如快了多少）、還有什麼要使用者做或還沒好；next 0–3 句的陣列，說這次刻意不做、留到之後的事和接下來的計畫，沒有就省略。寫給沒參與開發的人看，從使用者看得到的變化寫起，純內部改動合併成一條底層；不寫 AC、切片的編號與數量、檔名、測試數字和開發過程）、conclusion（一句白話總結）、done、notDone、watch（已完成／還沒結束／要留意，一項一句）、fullTest（cmd、pass、fail、log 完整測試輸出檔）、humanSteps（要人執行的發版步驟）、retro（回顧建議）、worktree、overlap、notes、evidence、tempFiles，寫完再跑一次指令。`;
  // T-009：停在半路（卡住、做不下去）也要先交報告（D2）
  // CC-93：用量表由工作台指令算好寫進報告（不靠 AI 估）；指令路徑由伺服器執行期給（/api/spec/meta 的 usageCli，追蹤檔不得含家目錄）
  const cli = meta?.usageCli || '<工作台安裝目錄>/v2/core/spec/usage-cli.js';
  const usage = `用量統計由工作台的指令產生，不要自己算、估或改寫數字：報告指令已在附錄的「用量統計」一節留好 <!-- cc-usage:start --><!-- cc-usage:end --> 這組標記，重組報告時會保留標記之間的用量表；收尾子代理在最終 commit 前跑 node "${cli}" --id ${id} --report <報告 html 的路徑> --regressions <回歸數>，用量表會寫進標記之間，跟著收尾那筆一起 commit；之後每輪回饋的 commit 前也再跑一次更新。回歸數＝這次開發把原本能用的行為改壞、事後才修掉的件數（既有測試被改紅、回饋輪回報原本正常的功能壞了），沒有就填 0；這個指令同時把回歸數、規格缺口數和開發用量回填到這張單的需求規格紀錄，供日後比較審查輪數和開發時的缺口。派收尾子代理時把這個指令原文寫進派工 prompt。指令失敗時在附錄寫明錯誤訊息，不要自己補數字。`;
  const stop = `中途要停時（例如卡住做不下去），停之前也先照上面的規定寫好最終報告和 docs/specs/${id}_報告.html 並 commit（docs/specs 被 .gitignore 忽略的專案只留本機、不 commit）。`;
  // CC-70：切片交給子代理，主對話上下文不膨脹（rules.test.js 鎖字串）
  // 省 token（rules.test.js 鎖字串）：切片大小上限、模型依切片選、拍照另派、上下文上限交棒、大檔分段讀；子代理看不到這段指示，派工 prompt 要轉寫進去。
  // 交棒門檻 10 萬：實測子代理看不到準確上下文用量，自己估會偏低 15～40%
  // CC-89：T-017 主對話 191 次呼叫、最高 248k——整份讀 spec（約 4 萬）、自己更新報告與 ISSUES.md、自己 commit、重跑測試、記帳本、
  // 子代理背景測試的通知、報告守門誤擋，都搬給子代理或省掉；主對話每個切片只剩派工與一次硬證據驗收
  // CC-95 ②：派工卡由工作台指令從 spec 切出（core/spec/toolchain/card.js），子代理不再整份讀 spec；指令路徑由伺服器執行期給（/api/spec/meta 的 cardCli）
  const cardCli = meta?.cardCli || '<工作台安裝目錄>/v2/core/spec/card-cli.js';
  // CC-95 ⑥：切片與收尾子代理用工作台裝的自訂類型（core/spec/toolchain/agent.js），名稱由伺服器執行期給（/api/spec/meta 的 sliceAgent）；裝不了時不寫這句、照舊用預設類型
  const agentType = meta?.sliceAgent ? `每次派工（含收尾子代理）都在 Agent 工具寫 subagent_type: "${meta.sliceAgent}"：這是工作台裝的切片子代理，只帶 Read、Grep、Glob、Bash、PowerShell、Edit、Write，不載 skill 清單，啟動比一般子代理少約 1 萬 tokens；回報找不到這個類型時才改用預設類型。` : "";
  // CC-97：收尾前派一個驗收子代理，只比對 diff 是否違反「不做什麼」與「必須不變」；機械檢查已在 finish-cli，卡片由 verify-cli 切出
  const verifyCli = meta?.verifyCli || '<工作台安裝目錄>/v2/core/spec/verify-cli.js';
  // CC-120：T-021 收尾完整測試的失敗被說成「與本單無關」沒人查——開工前存基準線、收尾由程式比對，新增失敗交回修
  const baselineCli = meta?.baselineCli || '<工作台安裝目錄>/v2/core/spec/baseline-cli.js';
  const baselineSave = `開工時（派 S1 之前）主對話先存完整測試的基準線：跑 node "${baselineCli}" ${id} --save（自動偵測完整測試指令：Unity 專案用 uloop run-tests、有 npm test 的用 npm test；偵測不到就在 -- 後面給完整測試指令），前景跑、Bash 明寫 timeout: 600000，只看它印的一行、不讀輸出檔；結束碼 2（跑不了或認不得輸出）時照錯誤訊息修指令重跑，修不好就記進最終報告的 watch、照常開工。`;
  const baselineCompare = `收尾子代理的完整測試用 node "${baselineCli}" ${id} --compare 跑（沿用基準線的指令，列出新增失敗／既有失敗／已修好，結果存進 fulltest-compare.json，報告指令會把它列進總覽），派收尾子代理時把這個比對指令原文寫進派工 prompt。比對結束碼 1（有新增失敗）時，收尾子代理不寫最終報告、不結案，只回新增失敗清單交回；主對話照回饋輪派子代理修（修正要有帶標記的 commit），再派收尾子代理重跑比對，直到沒有新增失敗。只有出現在比對的「既有失敗」清單裡的失敗，才可以在報告寫成「與本單無關」；其他失敗一律當成這次改壞的。既有失敗和已修好寫進 final.json 的 fullTest.note。`;
  const verifyStep = `全部切片做完、派收尾子代理之前，先做收尾驗收：主對話跑 node "${verifyCli}" ${rel(r)}，指令只印出驗收卡路徑（約束清單、這次帶標記 commit 的 diff、機械檢查結果，放在 .git 底下），主對話不讀卡；派一個驗收子代理（model 用 opus，比對約束要判讀），派工 prompt 只寫驗收卡路徑和「照卡上的規則做，只寫 verify.json、不改其他檔、不 commit」。驗收子代理只回違反件數與 verify.json 路徑；主對話不自己修違反項，也不另派子代理修（同模型有共同盲點，誤報會造成白改）。收尾子代理把 verify.json 併進收尾那筆 commit，每個違反項用 ask-cli 加一題待確認（「V<n> <約束編號> 一句違反什麼（A 是違反要修／B 不算違反）」），這些題沒回覆前不結案；沒有 ISSUES.md 那一行時改寫進 final.json 的 watch。人回覆要修的，照回饋輪修正。`;
  const sub = `每個切片都派子代理開發，主對話只派工和驗收，不在主對話直接改程式、不自己更新報告，以免上下文膨脹；主對話每個切片的目標是約 10 次工具呼叫內。主對話開工時只用 Grep 抓 spec 的切片表、擋住關係和 AC 編號，不整份讀 spec，也不讀程式。${baselineSave}每個切片派工前，主對話先跑 node "${cardCli}" ${rel(r)} <切片編號>（切片拆給多個子代理時加 --acs <這個子代理負責的 AC，逗號分隔>），由工作台從 spec 切出派工卡：該片 AC 全文、相關需求與影響地圖列、引用到的基準線與決策、全域約束（不做什麼全文與所有「必須不變」標題）、相關事實、前面切片 JSON 裡的 handoff 交接、依影響地圖 file:line 在派工當下切出的相關程式摘錄；指令只印出卡片路徑，主對話不讀卡片。派工 prompt 只寫派工卡路徑、切片編號、AC 編號和一句「先讀派工卡，照卡上的「子代理規則」做」，不轉寫規則（規則由派工卡帶，主對話每次轉寫約 2K 輸出 token）；子代理先讀派工卡，不整份讀 spec、不 grep 整份 spec，卡上沒有的才用 Grep 到 spec 找那一段；程式摘錄只是派工當下的摘錄，改檔前照原檔為準。派工卡放在 .git 底下，不 commit。開發子代理負責整個切片：開工前檢查、TDD 開發、拍證據、把規格缺口寫進 ISSUES.md 的待確認（改之前先重讀最新版、只改相關行）、寫這個切片的報告 JSON 並跑報告指令，最後照每片兩筆 commit：先程式＋測試，再該切片的證據和報告更新；開工前檢查發現新的重疊時不改任何檔就交回，由主對話開 worktree 後重派。子代理回報要精簡，只回 commit hash、每條 AC 一行（AC｜符合／不符合／要人實測｜證據路徑）、新增的缺口題號、測試結果檔路徑，不貼完整過程。主對話驗收只看硬證據：一個指令跑 git show --numstat <commit> 和測試結果檔的結尾幾行，對得上就派下一個切片，不重讀 spec、程式或報告，也不重跑測試；對不上才派子代理查。驗收、回報和派下一片放在同一則回覆：一個指令同時跑驗收和下一片的派工卡指令，對得上就在呼叫 Agent 的同一則訊息裡寫一行回報「S<n> 符合 <commit>｜每個 AC 編號接四、五個字說它驗什麼｜新缺口題號或無」，派出去後不再另寫摘要；對不上、有回歸或要人決定時才多寫。主對話不另寫進度帳本，切片 JSON 就是帳本；不另派報告骨架子代理，報告指令會把還沒做的 AC 列成「開發中」卡片。${verifyStep}全部切片做完時派一個收尾子代理跑一次完整 npm test、寫最終報告、final.json 和回顧文件、更新 ISSUES.md 那一行。${baselineCompare}切片子代理只跑這個切片相關的測試檔（node --test <檔案>），完整 npm test 整輪只跑一次、交給收尾子代理；子代理跑測試和長指令一律在前景跑，不用 run_in_background（背景工作的完成通知會打到主對話，每則都讓主對話多讀一次整段上下文），Bash 工具明寫 timeout: 600000（預設 120 秒逾時會被自動丟到背景），也不用 until／sleep 輪詢；不用 python3，處理檔案改用 node 或 Edit（Windows 的 python3 常是商店空殼，會卡到逾時並留下背景 shell）；主對話收到子代理還沒交回的通知時不呼叫工具、只回一句。派工前先檢查切片大小：超過 8 條 AC，或同時跨兩層以上（純邏輯與測試／路由與 API／UI 與畫面），就拆給多個子代理依序做，交接寫進切片 JSON 的 handoff（改了哪些檔與函式、新增公開成員、下一片注意事項），下一張派工卡由指令自動併入，派工 prompt 不另外轉寫，不叫下一個子代理重新探索。派工時主對話依切片需求選子代理的模型，每次派工都在 Agent 工具明寫 model，不讓子代理沿用主對話的模型：派工卡指令印出「建議模型：sonnet」的是純邏輯切片（沒碰 UI／畫面／場景／實機），一律派 sonnet，不因要設計或牽涉多個模組改派 opus；其餘預設用 sonnet，照明確規格的機械性改動（含純邏輯層、照規格調整 UI 和收尾子代理）一律 sonnet，只有要設計、除錯、牽涉多個模組或 AI 判讀的才用 opus；sonnet 子代理同一片驗證連續失敗 2 次就改派 opus 重做；選了什麼和一句理由寫進最終報告的附錄。${agentType}子代理估計上下文到約 10 萬 tokens 時，先 commit 已完成且驗證過的部分並交回（附剩下的 AC 和接手要知道的重點），主對話再派新的子代理接手。讀大檔一律先用 Grep 找位置，再用 offset／limit 讀需要的段落，不整份讀。主對話不自己用 Read 看圖。這幾條（上下文上限、讀檔方式、截圖規則、測試範圍、前景跑測試、回報格式）派工卡的「子代理規則」段已經寫好，切片派工 prompt 不轉寫，和 spec 裡「自行驗證」段落衝突時以派工卡的「子代理規則」為準；收尾子代理沒有派工卡，它的派工 prompt 才照這些規則寫。`;
  // T-039 R3：子代理 description 命名約定，用量統計依它把成本歸到切片（和 toolchain/card.js 的 sliceRules 同一套，rules.test.js 鎖字串）
  const naming = '子代理 description 命名約定（工作台依它把用量歸到切片）：派給某切片的所有子代理（開發、審查、修正、自驗重拍）都要寫 description，所有子代理的 description 以 S<n> 開頭（S4a、S4b 歸 S4）；收尾、驗收子代理的 description 以「收尾」或「驗收」開頭。';
  // T-039 R6：守護型同片規則（獨立一組，devPrompt 不帶；和 toolchain/card.js 的 sliceRules、render.js 同一套，rules.test.js 鎖字串）
  const guardRule = '切片規劃：同一行為的測試、守護型測試和它守的實作放在同一片，不拆到不同切片；守護型測試（本來就會過、用來鎖住不能破的行為）不必先紅，證據改用 evidence-cli 的 --guard <理由> 存。';
  return `請照 ${rel(r)} 全自動開發 ${id}：不要停下等我，一次做到底；一次做一個切片，從 S1 開始，照「擋住關係」的順序。${sub}${naming}${guardRule}${pfTool}${pf}${overlap}每筆 commit 標題寫「<類型>(<範圍>): [S<n>] 短說明」（30 字內），「為什麼」寫在內文、內文結尾帶 [${id} AC…]；commit 以切片為單位、每個切片兩筆：先一筆程式＋測試（feat／fix／test），再一筆該切片的證據、切片 JSON 和報告更新（docs，標題寫「[S<n>] 證據與報告 [${id} AC…]」，AC 標記接在標題尾端）；只有文件的切片一筆就好；切片太大要拆時照「同一個動作」拆（同一種改法改了多個檔是一筆），不照檔案拆；報告和證據的補修不單獨 commit，併進它所屬的那一筆；回顧文件和最終報告是收尾的一筆；驗收後同一輪回饋的修正併成一筆。${flow}每條 AC 都要有對應的測試或驗證證據。${tdd}${tools}${ev}${self}${retro}${close}遇到 spec 沒寫的事不要自己補，照 spec 裡「規格缺口回報」的格式回報${gap}，先做不受影響的切片；${autoGap}就算是為了守住基準線、或看起來很小的順手修正，只要 spec 沒寫就不准自己補。舊行為基準線列的行為必須維持不變。回報進度時，每個 AC 編號都要附一句它在驗什麼，不能只列編號；要人實測的 AC 不停，寫進最終報告${verify}。${report}${json}${usage}${stop}`;
}
// 產出後伺服器會在目標專案 ISSUES.md 記一行 ticket（「接續與待辦」插件開著才會）
function issueNote(r) {
  const i = r.result?.issue;
  if (!i) return '<p class="hint">待辦：還沒寫進 ISSUES.md（「接續與待辦」插件關著時不寫）。</p>';
  if (i.skipped) return `<p class="hint">待辦：${esc(i.skipped)}</p>`;
  if (i.error) return `<p class="hint">待辦：寫 ISSUES.md 失敗：${esc(i.error)}</p>`;
  return `<p class="hint">待辦：${i.created ? '已在' : '已更新'}專案的 <code>ISSUES.md</code>（${esc(i.id)}）。開發時 commit 帶 <code>[${esc(i.id)} AC…]</code>，待辦區就會顯示 AC 進度；撞到規格缺口會寫成那一行的待確認。</p>`;
}
// 待辦裡已回覆、還沒寫回 spec 的缺口（T-018 R3）：數量由 GET /api/spec/runs/:id 的 gaps 給
const gapNote = (n, locked = false) => (n ? `<div class="row gap-note"><span class="hint">待辦裡有 ${n} 題規格缺口的回覆還沒寫回 spec</span><button id="o-writeback"${locked ? ' disabled' : ''}>把待辦回覆寫回 spec</button></div>` : '');
function resultPanel(r) {
  // T-024：照樣寫檔、審查沒通過時卡片改成警示樣式（沿用 .wait 的黃框），開發按鈕不當主要按鈕
  const bad = unpassed(r);
  const lock = panelLocks(r); // T-027 R13：判讀中停用調整送出與寫回
  return `<div class="card result${bad ? ' wait' : ''}"><h2>${bad ? withIconHtml('triangle-alert', '規格已寫出，但審查沒通過') : withIconHtml('circle-check', '規格已寫出', 'ok')}${copyMdBtn('spec')}${reportBtn(r)}</h2>
    ${bad ? '<p class="hint">spec 檔的定案審查還列著會做錯的項目。開發前先用下方「調整這份 spec」修掉，或確認可以接受再開發。</p>' : ''}
    <div class="row"><code>${esc(r.result.file)}</code></div>
    <div class="row acts-row"><button id="o-file">開啟檔案</button><button id="o-folder">在資料夾中顯示</button><button id="o-copy">複製 Markdown</button><button id="o-prompt">複製開發指示</button><button id="o-auto-dev">全自動開發 →</button><button id="o-dev"${bad ? '' : ' class="primary"'}>開新對話照 spec 開發 →</button></div>
    ${rebaseSectionHtml(r, driftOf(r), { choosing: !!S.choosing[r.id], sinceJudge: S.since[r.id]?.token === r.rebase?.token ? S.since[r.id]?.n : null })}
    <div class="field adjust"><label for="o-adj-text">調整這份 spec</label><textarea id="o-adj-text" rows="3" placeholder="要微調或修改哪裡？例：AC2.1 的逾時改成 60 秒">${esc(draft(r).adjust || '')}</textarea>
      <label class="hint"><input type="checkbox" id="o-adj-full"> 含新需求：從步驟 1 重跑（分類、掃描都重做；題目文字和上次相同的沿用上次答案）</label>
      <div class="go"><button id="o-adjust"${!lock.adjust && String(draft(r).adjust || '').trim() ? '' : ' disabled'}>送出調整 → 回到一次問完</button>${lock.adjust ? '<span class="hint">判讀中，先等判讀完或取消判讀</span>' : ''}</div></div>
    <p class="hint">「開新對話照 spec 開發」會在目標專案開一個新對話，第一句話就是開發指示（開之前還能改），每個切片做完都更新 <code>docs/specs/${esc(r.input.ticketId)}_報告.html</code>。「全自動開發」換成全自動版的指示：遇到規格缺口、要人實測時不停下，一次做到底；做完或停下前都會交最終報告和 _報告.html。報告漏寫時，「接續與待辦」的 Claude 端會在那一輪結尾擋一次，提醒補上。</p>
    ${issueNote(r)}
    ${gapNote(S.gaps[r.id] || 0, lock.writeback)}
    <div class="md">${mdToHtml(r.steps.spec.markdown)}</div></div>`;
}

// ── 即時更新（圖層關著也收：要能提示「等你回覆」「完成」） ──
bus.on('ws:spec', ({ ev }) => {
  if (!S.loaded || !ev) return;
  if (ev.type === 'run') {
    const prev = S.runs.find((x) => x.id === ev.run.id);
    upsert(ev.drift ? { ...summaryOf(ev.run), drift: ev.drift } : summaryOf(ev.run));
    if (prev && prev.status !== ev.run.status && !L) {
      const name = `需求規格 ${ev.run.input.ticketId}`;
      if (ev.run.status === 'waiting') toast(`${name} 停下來等你回覆，按頂列的「需求規格」按鈕查看`, { ms: 8000 });
      else if (ev.run.status === 'done') toast(doneToastText(name, ev.run), { ms: 8000, err: unpassed(ev.run) });
      else if (ev.run.status === 'error') toast(`${name} 出錯停下來了：${ev.run.error || ''}`, { err: true, ms: 8000 });
    }
    if (root && S.view === 'run' && S.cur?.id === ev.run.id) {
      const before = S.cur.status;
      const keep = main.scrollTop;
      S.cur = ev.run; renderRun();
      main.scrollTop = before !== ev.run.status && ev.run.status !== 'running' ? 0 : keep; // 停下來（等你／完成／出錯）時，面板在最上面
    }
    renderList(); updateTopBtn();
  } else if (ev.type === 'log' && root && S.view === 'run' && S.cur?.id === ev.runId) {
    S.cur.steps[ev.step].log.push(ev.line);
    const el = $(`#log-${ev.step}`);
    if (el) { const stick = el.scrollTop + el.clientHeight >= el.scrollHeight - 8; el.insertAdjacentHTML('beforeend', logLine(ev.line)); if (stick) el.scrollTop = el.scrollHeight; }
  }
});

// 啟動時先抓一次紀錄，讓頂列 Spec 按鈕知道有沒有在等你的（插件關著時伺服器回未啟用，安靜略過）
// 先拿不算落後欄位的那份（快），第一次開面板就不用等；完整那份（每筆跑 git）背景補上
export async function loadSpecRuns() {
  try {
    const [m, x] = await Promise.all([S.meta || call('GET', '/api/spec/meta'), call('GET', '/api/spec/runs?drift=0')]);
    S.meta = m; if (!S.loaded) S.runs = x.runs; S.loaded = true; updateTopBtn();
  } catch { return; /* 插件沒啟用 */ }
  call('GET', '/api/spec/runs').then((x) => { S.runs = x.runs; updateTopBtn(); if (root) renderList(); }).catch(() => {});
}

// pre：從需求簡報／需求問答升級過來的預填 { raw, brief, project }（T-007 R8）；不帶＝和以前一樣
export async function openSpec(pre = null) {
  const prefill = () => { S.form = { ...newForm(), raw: pre.raw || '', brief: pre.brief || null, ...(pre.project ? { project: pre.project } : {}), prefill: true }; S.view = 'new'; };
  if (L) { if (pre) { prefill(); renderNew(); renderList(); } return; }
  root = document.createElement('div'); root.className = 'sp';
  root.innerHTML = `<aside class="sp-runs"><div class="sp-head"><button class="primary sp-newbtn">${withIconHtml('plus', '新需求')}</button>
    <input class="sp-q" type="search" placeholder="搜尋編號、標題、專案" aria-label="搜尋需求規格紀錄" value="${esc(listFilter.q)}">
    <div class="sp-chips" role="group" aria-label="依狀態篩選"></div></div><div class="sp-list"></div></aside><div class="sp-main"></div>`;
  main = $('.sp-main');
  $('.sp-newbtn').onclick = () => { if (!S.meta) return; renderNew(); renderList(); };
  $('.sp-q').oninput = (e) => { listFilter.q = e.target.value; renderList(); };
  L = openLayer({ title: '需求規格', icon: 'compass', wide: true, cls: 'spec', onClose: () => { L = null; root = null; main = null; clearInterval(tick); S.form = formAfterClose(S.form); expanded.clear(); } });
  L.body.classList.add('flush');
  L.body.append(root);
  // 外框先出來；列表的落後欄位每筆都要跑 git（HEAD 一變就重算），手上沒有清單時先拿不算落後的那份（?drift=0），
  // 內文畫完才背景抓完整那份補上，免得兩百多個 git 子行程拖慢打開時載入的那筆紀錄
  if (!S.loaded || !S.meta) {
    main.innerHTML = '<p class="hint">載入中…</p>';
    try { [S.meta, S.runs] = await Promise.all([call('GET', '/api/spec/meta'), call('GET', '/api/spec/runs?drift=0').then((x) => x.runs)]); S.loaded = true; }
    catch (e) { toast(e.message, { err: true }); L?.close?.(); return; }
    if (!root) return; // 載入中就被關掉
  }
  if (pre) prefill();
  if (S.meta.mock) L.setTitle('需求規格（假 claude 測試模式）');
  tick = setInterval(() => $$('.elapsed[data-start]').forEach((el) => { el.textContent = dur(el.dataset.start, null, el.dataset.base); }), 1000);
  // 上次看的那筆還在就接回去；沒有就停在新需求
  const cur = !pre && S.view === 'run' && S.cur && S.runs.find((x) => x.id === S.cur.id);
  if (cur) await openRun(cur.id); else renderNew();
  renderList();
  call('GET', '/api/spec/runs').then((x) => {
    S.runs = x.runs;
    if (!root) return;
    renderList();
    // 落後列只出現在完成的結果面板；正在輸入就不重畫，免得打斷
    if (S.view === 'run' && S.cur?.status === 'done' && !L.body.contains(document.activeElement)) renderRun();
  }).catch(() => { /* 沿用手上那份 */ });
}
