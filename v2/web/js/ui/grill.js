// grill.js — 需求問答（grill 插件的對話版；面板版在 grillrun.js）：claude 寫好一輪題目 → 該分頁標記待作答（作用中的分頁直接開面板）→ 逐題選／寫／略過 → 一次送回同一個終端
import { h, toast, withIcon } from '../util.js';
import { api, bus } from '../api.js';
import { plug } from '../store.js';
import { openLayer, ask } from './layer.js';
import { T, activeTab, activate, inject, tabTitle } from '../tabs.js';
import { rich, editBeforeSend } from './issues.js';

const asks = new Map();   // 終端 id → 這一輪的題目
const drafts = new Map(); // `${終端 id}|${at}` → Map(題號 → { v, how })；關掉面板再開答案還在
const seen = new Set();   // 已通知過的那一輪
const opened = new Set(); // 已自動開過面板的那一輪：按「稍後再答」後切回分頁不再跳出
let board = null;         // { termId, L }

const keyOf = (a) => `${a.termId}|${a.at}`;
function draftOf(a) {
  const k = keyOf(a);
  if (!drafts.has(k)) drafts.set(k, new Map(a.questions.filter((q) => q.rec).map((q) => [q.id, { v: q.rec, how: 'rec' }]))); // 預設選在推薦答案上
  return drafts.get(k);
}

export async function loadGrill() {
  if (!plug.on('grill.ask-board')) { asks.clear(); markTabs(); return; }
  const r = await api.get('/api/grill');
  if (!r.ok) return;
  asks.clear();
  for (const a of r.items || []) {
    if (a.error) { if (!seen.has(keyOf(a))) { seen.add(keyOf(a)); toast(`Claude 寫的題目格式不對：${a.error}`, { err: true, ms: 6000 }); } continue; }
    asks.set(a.termId, a);
  }
  for (const k of [...drafts.keys()]) if (![...asks.values()].some((a) => keyOf(a) === k)) drafts.delete(k);
  if (board && keyOf(asks.get(board.termId) || {}) !== board.key) board.L.close(); // 這一輪已答或被換掉
  markTabs();
  for (const a of asks.values()) {
    if (seen.has(keyOf(a))) continue;
    seen.add(keyOf(a));
    const tab = T.tabs.find((t) => t.id === a.termId);
    if (tab && tab.id === T.active) { opened.add(keyOf(a)); openGrill(a.termId); }
    else if (tab) toast(`「${tabTitle(tab)}」有 ${a.questions.length} 題等你作答（切過去會打開面板）`, { ms: 5000 });
  }
}
function markTabs() {
  let changed = false;
  for (const t of T.tabs) { const v = asks.has(t.id); if (!!t.grill !== v) { t.grill = v; changed = true; } }
  if (changed) bus.emit('tabs');
}

export function openGrill(termId) {
  const a = asks.get(termId); if (!a) return;
  if (board?.termId === termId) return;
  board?.L.close();
  const got = draftOf(a);
  const L = openLayer({ title: `需求問答：${a.topic}（第 ${a.round} 輪・${a.questions.length} 題）`, icon: 'circle-help', wide: true, onClose: () => { if (board?.L === L) board = null; } });
  board = { termId, key: keyOf(a), L };
  const list = h('div.gq-list'), status = h('span.dim.grow');

  const draw = () => {
    keepScroll(list, () => list.replaceChildren(...a.questions.map((q, i) => card(q, i))));
    const n = a.questions.filter((q) => got.get(q.id)?.how && got.get(q.id).how !== 'skip').length;
    status.textContent = `已答 ${n}／${a.questions.length}${n < a.questions.length ? `（其餘 ${a.questions.length - n} 題送出時當略過）` : ''}`;
  };
  const card = (q, i) => qCard(q, i, got, draw);

  const send = async () => {
    const tab = T.tabs.find((t) => t.id === termId);
    if (!tab || !tab.alive) return toast('這個對話的終端已關閉，回覆送不回去', { err: true });
    const lines = a.questions.map((q) => { const x = got.get(q.id); return `${q.id} ${q.title} → ${!x || x.how === 'skip' ? '（略過，先不決定）' : x.v}`; });
    const text = await editBeforeSend(`回覆第 ${a.round} 輪（${a.topic}）：\n${lines.join('\n')}\n完整題目與回答：${a.record}`, `回覆第 ${a.round} 輪`);
    if (!text) return;
    const answers = Object.fromEntries([...got].map(([k, v]) => [k, v]));
    const r = await api.post('/api/grill/done', { termId, answers });
    if (!r.ok) return toast('存紀錄失敗：' + r.error, { err: true });
    if (tab.id !== T.active) activate(tab.id);
    inject(text, { tab });
    drafts.delete(keyOf(a)); L.close();
    toast('已送回對話，紀錄存在 ' + r.record.split(/[\\/]/).slice(-2).join('/'));
  };
  const later = h('button', { title: '關掉面板，分頁上的問號點了可以再打開（選過的會保留）', on: { click: () => L.close() } }, '稍後再答');
  const drop = h('button.danger', { title: '丟掉這一輪（不送回對話）', on: { click: async () => {
    if (!(await ask({ title: '丟掉這一輪？', message: '題目不會送回對話，Claude 會一直等你回覆；之後要自己在對話裡告訴它。', ok: '丟掉', danger: true }))) return;
    await api.post('/api/grill/dismiss', { termId }); L.close();
  } } }, '丟掉這輪');
  L.body.append(list);
  L.setFoot(status, drop, later, h('button.primary', { on: { click: send } }, withIcon('play', '送出回覆')));
  draw();
}

// 重畫時記住每一層外框的捲動位置：被點的按鈕整個換掉會失焦，瀏覽器會把捲軸拉回頂端
export function keepScroll(el, fn) {
  const saved = [];
  for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollTop) saved.push([p, p.scrollTop]);
  fn();
  for (const [p, t] of saved) p.scrollTop = t;
}

// 一題的作答卡：got＝Map(題號 → { v, how })，改完呼叫 redraw（面板版 grillrun.js 也用）
export function qCard(q, i, got, redraw) {
  const cur = got.get(q.id), skip = cur?.how === 'skip', own = cur && cur.how === 'own' || (cur?.how === 'rec' && !q.recOpt);
  const set = (v) => { got.set(q.id, v); redraw(); };
  const write = async () => {
    const v = await ask({ title: `${q.id}：自己寫答案`, input: own ? cur.v : '', multiline: true, ok: '確定' });
    if (v && v.trim()) set({ v: v.trim(), how: v.trim() === q.rec ? 'rec' : 'own' });
  };
  const chip = (o) => h('button.chip', { class: [cur?.v === o && !skip ? 'on' : '', o === q.rec ? 'def' : ''].join(' '), title: o === q.rec && q.why ? '推薦：' + q.why : null,
    on: { click: () => set({ v: o, how: o === q.rec ? 'rec' : 'pick' }) } }, o, o === q.rec && [' ', withIcon('star', '推薦', 'fill')]);
  return h('div.iq.gq', { class: cur && !skip ? 'done' : skip ? 'skipped' : '' },
    h('div.iq-t', h('span.iq-n', String(i + 1)), h('span.grow', h('b', `${q.id}　${q.title}`))),
    q.body && q.body !== q.title && h('div.gq-b', rich(q.body)),
    q.rec && h('div.iq-m', '推薦：', rich(q.rec), q.why && h('span', `　— ${q.why}`)),
    h('div.iq-o', q.options.map(chip),
      h('button.chip', { class: own && !skip ? 'on' : '', title: '不在選項裡：自己寫答案', on: { click: write } },
        withIcon('pencil', own && !skip ? (cur.v.length > 24 ? cur.v.slice(0, 24) + '…' : cur.v) : '自己寫答案')),
      h('button.chip', { class: skip ? 'on' : '', title: '這題先不決定', on: { click: () => set({ v: '', how: 'skip' }) } }, '略過')));
}

export function wireGrill() {
  bus.on('ws:grill', () => loadGrill());
  bus.on('ws:hello', () => setTimeout(() => loadGrill(), 300)); // 分頁重建後才標得上
  bus.on('grill:open', (id) => openGrill(id)); // 分頁上的問號（tabs.js 不直接 import 這裡，免得循環）
  bus.on('active', () => {
    const t = activeTab(); const a = t && asks.get(t.id);
    if (a && !board && !opened.has(keyOf(a))) { opened.add(keyOf(a)); openGrill(t.id); }
  });
}
