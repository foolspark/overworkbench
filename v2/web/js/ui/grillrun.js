// grillrun.js — 需求問答（grill 插件的面板版）：版面照「需求規格」：左邊紀錄、右邊主畫面。
// 輸入主題 → 伺服器每輪跑 claude -p 出題 → 在這裡逐題作答 → 下一輪 → 有共識時看定案。
// 關掉圖層只是收起：出題在伺服器繼續，出好題或有共識時會提示，再按頂列的「需求」接回來（通知也可以直接點開）。紀錄可讀（Markdown）、可移除（搬進 trash）。
import { h, toast, withIcon, icon } from '../util.js';
import { api, bus } from '../api.js';
import { openLayer, ask, menu } from './layer.js';
import { onContextMenu } from '../longpress.js';
import { chipOrder, recentMenu } from '../recent-map.js';
import { openNewConversation } from './newconv.js';
import { rich } from './issues.js';
import { qCard as oldCard, keepScroll } from './grill.js'; // 舊紀錄（沒有 format）照舊用對話版的 DOM 卡
import { qCard, bindQCards, panelAnswers, mustAnswer } from './qcard.js'; // 新紀錄（format:'brief'）和需求規格共用的題目卡
import { grillCostText } from '../cost-view.js';
import { plug } from '../store.js';
import { openSpec } from './spec.js';
import { grillDoneButtons, specPrefill, formAfterClose } from '../upgrade-map.js';
import { lazyCall } from '../lazy.js';

const RUN_ST = { running: ['run', '出題中'], waiting: ['warn', '等你作答'], done: ['ok', '有共識'], error: ['err', '出錯'], cancelled: ['err', '已停止'] };
const MODELS = [['opus', 'Opus（問得最深）'], ['sonnet', 'Sonnet（比較快）'], ['haiku', 'Haiku（最快，適合試跑）'], ['default', 'claude 預設']];
const base = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || p;
const when = (iso) => String(iso || '').slice(5, 16).replace('T', ' ');

const S = { runs: [], prefs: {}, dir: '', cur: null, view: 'new', form: null, drafts: new Map(), loaded: false };
let L = null, side = null, main = null;

async function call(method, path, body) {
  const r = method === 'GET' ? await api.get(path) : await api.post(path, body || {});
  if (!r.ok) throw new Error(r.off ? '「需求問答」插件沒有啟用' : r.error || '失敗');
  return r;
}
const act = (id, action, body) => call('POST', `/api/grill/runs/${id}/${action}`, body).catch((e) => { toast(e.message, { err: true }); return null; });
const badge = (st) => { const [c, t] = RUN_ST[st] || ['', st]; return st === 'running' ? h('span.badge.run', withIcon('loader-circle', t, 'spin')) : h('span.badge', { class: c }, t); };
const summaryOf = (r) => ({ id: r.id, createdAt: r.createdAt, status: r.status, topic: r.topic, project: r.project, rounds: r.rounds.length });
const upsert = (s) => { const i = S.runs.findIndex((x) => x.id === s.id); if (i >= 0) S.runs[i] = s; else S.runs.unshift(s); };
const mdPath = (r) => `${S.dir}\\${r.id}\\record.md`.replace(/\//g, '\\');

// 需求鈕（T-042 R6）：只經 bus 回報這一級的狀態（出題中＝working、有等你作答的＝ready），彙整與畫面在 app.js
function reportReq() {
  bus.emit('req:status', { kind: 'grill', working: S.runs.some((r) => r.status === 'running'), ready: S.runs.some((r) => r.status === 'waiting') });
}

function renderList() {
  reportReq();
  if (!side) return;
  side.replaceChildren(
    h('button.primary.sp-newbtn', { on: { click: () => { renderNew(); renderList(); } } }, withIcon('plus', '新主題')),
    ...(S.runs.length ? S.runs.map((r) => h('div.it', { class: S.view === 'run' && S.cur?.id === r.id ? 'cur' : '', on: { click: () => openRun(r.id) } },
      h('div.t', h('span.grow', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, r.topic.split('\n')[0]), badge(r.status)),
      h('div.s', `${r.rounds} 輪｜${r.project ? base(r.project) + '｜' : ''}${when(r.createdAt)}`))) : [h('div.empty.dim', '還沒有紀錄')]));
}

// ── 新主題 ──
function renderNew() {
  S.view = 'new'; S.cur = null;
  const f = S.form || (S.form = { topic: '', project: '', model: S.prefs.model || 'opus' });
  // 從需求簡報帶來的（T-007 R8）：要你決定的題直接成為第 1 輪，讀檔能回答的交給 AI 查
  const open = (f.brief?.open || []).filter((q) => !q.decision), human = open.filter((q) => q.resolveBy === 'human').length;
  const pre = f.brief ? h('div.field', h('label', '0. 從需求簡報帶來的 brief'),
    h('div.row', h('span.hint.grow', `目標：${f.brief.goal || '—'}｜待確認 ${open.length} 題（要你決定的 ${human} 題直接成為第 1 輪，其餘交給 AI 查）`),
      h('button#g-unprefill', { on: { click: () => { S.form = null; renderNew(); } } }, '取消'))) : null;
  const topic = h('textarea', { rows: 6, placeholder: '要被問的主題或計畫，越具體越好。\n例：幫這個 App 加深色模式切換，要決定開關放哪、預設跟系統還是自訂…', on: { input: (e) => { f.topic = e.target.value; } } });
  topic.value = f.topic;
  const proj = h('input.grow', { placeholder: '（選填）C:\\Users\\...\\專案資料夾：給了 AI 會先自己讀程式碼查事實', value: f.project, on: { input: (e) => { f.project = e.target.value; } } });
  const pick = h('button', { on: { click: async () => {
    const r = await api.get('/api/pick-dir?current=' + encodeURIComponent(f.project || ''));
    if (r.available === false) toast('瀏覽器版沒有資料夾選擇器，請直接貼上路徑');
    else if (r.dir) { f.project = r.dir; proj.value = r.dir; }
  } } }, withIcon('folder-open', '瀏覽…'));
  const model = h('select', { on: { change: (e) => { f.model = e.target.value; } } }, MODELS.map(([v, t]) => h('option', { value: v, selected: v === f.model }, t)));
  const err = h('span.hint');
  const go = h('button.primary', { on: { click: async () => {
    if (!f.topic.trim()) { err.textContent = '請先輸入主題'; topic.focus(); return; }
    go.disabled = true;
    try { const r = await call('POST', '/api/grill/runs', { topic: f.topic, project: f.project, model: f.model, ...(f.brief ? { brief: f.brief } : {}) }); if (r.prefs) S.prefs = r.prefs; if (r.note) toast(r.note, { ms: 5000 }); /* note：背景工作的退路（#116） */ S.form = null; upsert(summaryOf(r.run)); S.cur = r.run; S.view = 'run'; renderRun(); renderList(); }
    catch (e) { err.textContent = e.message; } finally { go.disabled = false; }
  } } }, '開始出題 →');
  main.replaceChildren(h('div.card',
    h('h2', '輸入主題'),
    h('p.hint', 'AI 會照 grilling 的設計樹一輪一輪問你：每輪把現在就能決定的題目一次問完，每題附推薦答案。你在這裡逐題點選、自己寫或略過，送出後它接著出下一輪，直到沒有沒想過的分支，最後整理成定案。全程不會動到你的對話；紀錄存在左邊，可以閱讀或移除。'),
    pre,
    h('div.field', h('label', '1. 主題'), topic),
    h('div.field', h('label', '2. 專案（選填）'), h('div.row', proj, pick),
      chipOrder(S.prefs).length ? h('div.chips', chipOrder(S.prefs).map(({ dir: d, pinned }) => {
        const c = h('span.chip', { class: pinned ? 'pinned' : '', title: d, on: { click: () => { f.project = d; proj.value = d; } } }, pinned ? icon('pin') : null, base(d));
        onContextMenu(c, (x, y) => menu(x, y, recentMenu(d, pinned, async (body) => {
          try { S.prefs = (await call('POST', '/api/grill/prefs/recent', body)).prefs; } catch (e) { toast(e.message, { err: true }); return; }
          if (L && S.view === 'new') renderNew(); // 沿用 S.form：輸入框的內容照舊
        })));
        return c;
      })) : null),
    h('div.field', h('label', '3. 模型'), model, h('span.hint', '　每一輪是一次獨立的 claude -p（唯讀、不留 session）；有給專案時要先讀程式碼，可能要一兩分鐘。')),
    h('div.go', err, go)));
  topic.focus();
}

// ── 一筆紀錄 ──
async function openRun(id) {
  try { S.cur = (await call('GET', `/api/grill/runs/${id}`)).run; S.view = 'run'; renderRun(); renderList(); }
  catch (e) { toast(e.message, { err: true }); }
}
const draftOf = (r, round) => {
  const k = `${r.id}|${round.n}`;
  if (!S.drafts.has(k)) S.drafts.set(k, new Map(round.questions.filter((q) => q.rec).map((q) => [q.id, { v: q.rec, how: 'rec' }])));
  return S.drafts.get(k);
};
const ansText = (a) => (!a || a.how === 'skip' || !String(a.v || '').trim() ? '（略過）' : a.v);
// 新紀錄的回答文字：{choice} 對回選項、{choice:'other'} 是自己寫的；沒有＝略過
const briefAns = (q, a) => { if (!a || !a.choice) return '（略過）'; if (a.choice === 'other') return a.text; const o = q.options.find((x) => x.key === a.choice); return o ? `${o.key} ${o.text}` : '（略過）'; };
const briefDrafts = new Map(); // `${run id}|${輪}` → { answers }（qcard.js 的草稿形狀）
const briefDraftOf = (r, round) => { const k = `${r.id}|${round.n}`; if (!briefDrafts.has(k)) briefDrafts.set(k, { answers: {} }); return briefDrafts.get(k); };

// 新紀錄的作答頁：題目卡是 qcard.js（判斷／確認、擋住哪條、不能回頭、推薦，必答不預選）；沒選或按略過的題就是略過，必答也不擋送出
function briefWait(r, last) {
  const d = briefDraftOf(r, last);
  const list = h('div.gq-list'), status = h('span.hint.grow');
  list.innerHTML = last.questions.map((q) => qCard(q, d, { skip: true })).join('');
  const upd = () => {
    const n = Object.keys(panelAnswers(last.questions, d)).length, must = last.questions.filter((q) => mustAnswer(q) && !panelAnswers([q], d)[q.id]).length;
    status.textContent = `已答 ${n}／${last.questions.length}${n < last.questions.length ? '（其餘送出時當略過，留在待確認）' : ''}${must ? `，${must} 題要你決定的還沒選` : ''}`;
  };
  bindQCards(list, d, upd); upd();
  return h('div.card', h('h2', withIcon('circle-help', `第 ${last.n} 輪・${last.questions.length} 題`)),
    h('p.hint', '可以回頭的題已預選在預設（或建議）；要你決定的題不預選。每題可改選、自己寫或略過，送出後 AI 接著出下一輪。'),
    list,
    h('div.go', status,
      h('button', { title: '這一輪不答了，請 AI 直接整理目前的定案', on: { click: () => act(r.id, 'finish') } }, '不問了，直接收尾'),
      h('button.primary', { on: { click: async () => { const x = await act(r.id, 'answer', { answers: panelAnswers(last.questions, d) }); if (x) briefDrafts.delete(`${r.id}|${last.n}`); } } }, withIcon('play', `送出第 ${last.n} 輪`))));
}
// 新紀錄的定案：需求簡報（brief）＋決策＋還沒決定的題
function briefDone(r) {
  const b = r.brief, open = b.open.filter((q) => !q.decision);
  const sec = (t, a) => (a.length ? h('div', h('h3', t), a.map((x) => h('div.gq-past', '・', rich(x)))) : null);
  return h('div.card.result', h('h2', withIcon('circle-check', '有共識了', 'ok')),
    h('div.go', ...doneButtons(r)),
    h('p', h('b', '目標：'), b.goal),
    b.background && h('p', { style: { whiteSpace: 'pre-wrap' } }, b.background),
    sec('要做的事', b.do), sec('不做的事', b.dont), sec('驗收條件', b.ac), sec('完成怎麼證明', b.proof),
    r.decisions.length ? h('div', h('h3', '決策'), r.decisions.map((x) => h('div.gq-past', h('b', `${x.id} ${x.q}`), '　', rich(`${x.question} → ${x.choice ? x.choice + ' ' : ''}${x.text}`)))) : null,
    open.length ? h('div', h('h3', '還沒決定'), open.map((q) => h('div.gq-past', h('b', q.ref), '　', rich(q.question)))) : null);
}
function renderRun() {
  const r = S.cur; if (!r || !main) return;
  const top = main.scrollTop;
  const last = r.rounds[r.rounds.length - 1];
  const head = h('div.card',
    h('div.row', h('b.grow', { style: { whiteSpace: 'pre-wrap' } }, r.topic), badge(r.status)),
    h('div.hint', [r.project && `專案：${r.project}`, `建立：${when(r.createdAt)}`, `${r.rounds.length} 輪`, grillCostText(r)].filter(Boolean).join('｜')),
    h('div.row',
      h('button', { title: mdPath(r), on: { click: () => act(r.id, 'open') } }, withIcon('file-text', '開啟紀錄（Markdown）')),
      h('button', { on: { click: () => act(r.id, 'reveal') } }, withIcon('folder-open', '在資料夾中顯示')),
      h('button.danger', { disabled: r.status === 'running', on: { click: () => remove(r) } }, withIcon('trash-2', '移除'))));

  const done = r.rounds.filter((x) => x.answers);
  const past = done.length ? h('details.card', { open: r.status === 'done' },
    h('summary', h('b', `已答的 ${done.length} 輪（${done.reduce((n, x) => n + x.questions.length, 0)} 題）`)),
    done.map((x) => h('div', h('h3', `第 ${x.n} 輪`), x.questions.map((q) => r.format === 'brief'
      ? h('div.gq-past', h('b', `${q.id} ${q.question}`), h('span.dim', '　→ '), rich(briefAns(q, x.answers[q.id])))
      : h('div.gq-past', h('b', `${q.id} ${q.title}`), h('span.dim', '　→ '), rich(ansText(x.answers[q.id]))))))) : null;

  let now = null;
  if (r.status === 'running') {
    now = h('div.card', h('h2', withIcon('loader-circle', r.rounds.length ? `整理第 ${r.rounds.length + 1} 輪題目…` : '出第 1 輪題目…', 'spin')),
      h('p.hint', '可以關掉這個視窗去做別的，題目出好時會提示。'),
      h('div.log#gr-log', (r.log || []).map((t) => h('div.tool', t))),
      h('div.go', h('button', { on: { click: () => act(r.id, 'cancel') } }, withIcon('x', '停止'))));
  } else if (r.status === 'error' || r.status === 'cancelled') {
    now = h('div.card', h('h2', withIcon('triangle-alert', r.status === 'error' ? '出錯了' : '已停止', 'danger')),
      r.error && h('p', r.error),
      h('div.go', h('button.primary', { on: { click: () => act(r.id, 'retry') } }, withIcon('rotate-ccw', '重試'))));
  } else if (r.status === 'waiting' && last && !last.answers && r.format === 'brief') {
    now = briefWait(r, last);
  } else if (r.status === 'waiting' && last && !last.answers) {
    const got = draftOf(r, last);
    const list = h('div.gq-list'), status = h('span.hint.grow');
    const draw = () => {
      keepScroll(list, () => list.replaceChildren(...last.questions.map((q, i) => oldCard(q, i, got, draw))));
      const n = last.questions.filter((q) => got.get(q.id) && got.get(q.id).how !== 'skip').length;
      status.textContent = `已答 ${n}／${last.questions.length}${n < last.questions.length ? `（其餘送出時當略過）` : ''}`;
    };
    draw();
    now = h('div.card', h('h2', withIcon('circle-help', `第 ${last.n} 輪・${last.questions.length} 題`)),
      h('p.hint', '預設已選在推薦答案（星號）。每題可改選、自己寫或略過，送出後 AI 接著出下一輪。'),
      list,
      h('div.go', status,
        h('button', { title: '這一輪不答了，請 AI 直接整理目前的定案', on: { click: () => act(r.id, 'finish') } }, '不問了，直接收尾'),
        h('button.primary', { on: { click: async () => { const x = await act(r.id, 'answer', { answers: Object.fromEntries(got) }); if (x) S.drafts.delete(`${r.id}|${last.n}`); } } }, withIcon('play', `送出第 ${last.n} 輪`))));
  } else if (r.status === 'done' && r.format === 'brief' && r.brief) {
    now = briefDone(r);
  } else if (r.status === 'done' && r.summary) {
    const s = r.summary;
    now = h('div.card.result', h('h2', withIcon('circle-check', '有共識了', 'ok')),
      h('div.go', ...doneButtons(r)),
      s.text && h('p', { style: { whiteSpace: 'pre-wrap' } }, s.text),
      s.decisions.length ? h('div', h('h3', '定案'), s.decisions.map((d) => h('div.gq-past', h('b', d.q), '　', rich(d.decision)))) : null,
      s.open.length ? h('div', h('h3', '還沒決定'), s.open.map((x) => h('div.gq-past', '・', rich(x)))) : null);
  }
  main.replaceChildren(...[head, now, past].filter(Boolean)); // 沒有已答輪時 past 是 null，不能直接塞（會印成「null」）
  main.scrollTop = top;
}

// 已有共識時的按鈕：再問一輪｜對共識有疑問｜轉成需求規格（新紀錄有 brief、需求規格開著才有）｜開新對話照定案做（primary）
function doneButtons(r) {
  const want = new Set(grillDoneButtons({ hasBrief: !!r.brief, specOn: plug.bg('spec.grill-to-spec') }));
  return [
        h('button', { on: { click: async () => { const note = await ask({ title: '再問一輪', input: '', multiline: true, placeholder: '（選填）還想討論什麼、哪裡覺得沒問到', ok: '再出一輪' }); if (note !== null) act(r.id, 'more', { note: note || '' }); } } }, withIcon('refresh-cw', '再問一輪')),
        h('button', { title: '看完定案覺得哪裡要改或有疑惑：寫一句話，AI 只針對這點再出題', on: { click: async () => {
          const q = await ask({ title: '對共識有疑問', input: '', multiline: true, placeholder: '例：Q12 的定案我覺得不對，想改成…／「地圖事件」那段我看不懂', ok: '針對這點討論' });
          if (q && q.trim()) act(r.id, 'more', { note: `使用者看完上面的共識，對其中一部分有疑問或想修改：「${q.trim()}」。請只針對這一點出題釐清（必要時推翻原本的定案），其他已定案、沒被質疑的不要重問；釐清後 done＝true 並給出更新後的完整共識。` });
        } } }, withIcon('pencil', '對共識有疑問')),
        want.has('toSpec') && h('button', { title: '用這份定案開需求規格的起始表單：需求原文＝主題，已決定的題會成為 D1…Dk', on: { click: () => { L?.close(); openSpec(specPrefill(r)); } } }, withIcon('compass', '轉成需求規格')),
        h('button.primary', { title: '在專案開新對話，第一句話帶入定案紀錄（開之前還能改）', on: { click: () => { L?.close(); openNewConversation({ cwd: r.project || null, prefill: `請先讀 ${mdPath(r)}（「${r.topic.split('\n')[0]}」需求問答的定案紀錄），照裡面的定案做；「還沒決定」的部分先問我，不要自己補。` }); } } }, withIcon('play', '開新對話照定案做')),
  ];
}

async function remove(r) {
  if (!(await ask({ title: '移除這筆紀錄？', message: `「${r.topic.split('\n')[0]}」會搬進 ${S.dir.replace(/runs$/, 'trash')}，要救回來把資料夾搬回 runs 就好。`, ok: '移除', danger: true }))) return;
  if (!(await act(r.id, 'remove'))) return;
  S.runs = S.runs.filter((x) => x.id !== r.id);
  renderNew(); renderList();
}

// ── 即時更新（圖層關著也收：要能提示「題目出好了」） ──
bus.on('ws:grill-run', ({ ev }) => {
  if (!S.loaded || !ev) return;
  if (ev.type === 'run') {
    const prev = S.runs.find((x) => x.id === ev.run.id);
    upsert(summaryOf(ev.run));
    if (prev && prev.status !== ev.run.status && !L) {
      const name = `需求問答「${ev.run.topic.split('\n')[0].slice(0, 20)}」`;
      const fn = () => lazyCall('grillrun', 'openGrillRuns'); // 點通知直接開（T-042 D16；不記使用計數）
      if (ev.run.status === 'waiting') toast(`${name} 第 ${ev.run.rounds.length} 輪題目出好了，按頂列的「需求」作答`, { ms: 8000, fn });
      else if (ev.run.status === 'done') toast(`${name} 有共識了，按頂列的「需求」看定案`, { ms: 8000, fn });
      else if (ev.run.status === 'error') toast(`${name} 出錯停下來了：${ev.run.error || ''}`, { err: true, ms: 8000 });
    }
    if (main && S.view === 'run' && S.cur?.id === ev.run.id) {
      const changed = S.cur.status !== ev.run.status;
      S.cur = ev.run; renderRun();
      if (changed && ev.run.status !== 'running') main.scrollTop = 0;
    }
    renderList();
  } else if (ev.type === 'log' && main && S.cur?.id === ev.id) {
    (S.cur.log || (S.cur.log = [])).push(ev.text);
    const el = main.querySelector('#gr-log');
    if (el) { el.append(h('div.tool', ev.text)); el.scrollTop = el.scrollHeight; }
  }
});

export async function loadGrillRuns() {
  try { const r = await call('GET', '/api/grill/runs'); Object.assign(S, { runs: r.runs, prefs: r.prefs || {}, dir: r.dir, loaded: true }); reportReq(); } catch { /* 插件沒啟用 */ }
}

// pre：從需求簡報升級過來的預填 { topic, brief }（T-007 R8）；不帶＝和以前一樣
export async function openGrillRuns(pre = null) {
  const prefill = () => { S.form = { topic: pre.topic || '', project: '', model: S.prefs.model || 'opus', brief: pre.brief || null, prefill: true }; S.view = 'new'; };
  if (L) { if (pre) { prefill(); renderNew(); renderList(); } return; }
  try { const r = await call('GET', '/api/grill/runs'); Object.assign(S, { runs: r.runs, prefs: r.prefs || {}, dir: r.dir, loaded: true }); }
  catch (e) { toast(e.message, { err: true }); return; }
  if (pre) prefill();
  side = h('aside.sp-runs'); main = h('div.sp-main');
  L = openLayer({ title: '需求問答', icon: 'circle-help', wide: true, cls: 'spec', onClose: () => { L = null; side = null; main = null; S.form = formAfterClose(S.form); } });
  L.body.classList.add('flush');
  L.body.append(h('div.sp.gr', side, main));
  // 上次看的那筆還在就接回去；否則有等你作答的先開最新那筆；都沒有就停在新主題
  const keep = S.view === 'run' && S.cur && S.runs.find((x) => x.id === S.cur.id);
  const wait = S.runs.find((x) => x.status === 'waiting');
  if (pre) renderNew(); else if (keep || wait) await openRun((keep || wait).id); else renderNew();
  renderList();
}

