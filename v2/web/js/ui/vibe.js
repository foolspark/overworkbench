// vibe.js — 需求簡報（vibe 插件）：白話需求 → 快速模型整理成需求簡報（brief，T-007 R7）
// 有 brief 時可以升級：「送去需求問答」「轉成需求規格」（目標插件開著才顯示，R8）；升級不清空這裡的內容。
import { h, toast, copyText, withIcon, keyHint, isModEnter } from '../util.js';
import { api, bus } from '../api.js';
import { plug } from '../store.js';
import { openLayer, confirmBox } from './layer.js';
import { inject, activeTab } from '../tabs.js';
import { openNewConversation } from './newconv.js';
import { openGrillRuns } from './grillrun.js';
import { openSpec } from './spec.js';
import { vibeButtons, fillQuestion, grillPrefill } from '../upgrade-map.js';
import { lazyCall } from '../lazy.js';

// 關掉圖層只是收起：內容與進行中的整理都保留；只有「清除」或用掉結果（填入／開新對話）才清空
let S = null; // 跨開關保留的狀態與節點
let L = null; // 目前開著的圖層（收起時 null）

function build() {
  const src = h('textarea.vb-src', { placeholder: '用白話描述你想做什麼（' + keyHint('Ctrl+Enter') + ' 整理）\n例：工作台想加一個按鈕，把我亂講的需求整理成給 Claude 的規格…' });
  const model = h('select', { title: 'haiku 快又便宜；sonnet 較細但慢' }, h('option', { value: 'haiku' }, 'haiku（快）'), h('option', { value: 'sonnet' }, 'sonnet（細）'));
  const goBtn = h('button.primary', { on: { click: () => gen() } }, '整理');
  const status = h('span.dim');
  const out = h('textarea.vb-out.hide', { spellcheck: false });
  const hint = h('div.dim.hide', '可直接修改；回答「待確認」後補進上面再整理一次會更準。關掉只是收起，內容會保留。');
  const use = (fn) => () => { const t = out.value.trim(); reset(); L?.close(); fn(t); };
  const copyBtn = h('button', { on: { click: () => toast(copyText(out.value) ? '已複製' : '複製失敗') } }, '複製');
  const toGrillBtn = h('button', { title: '把這份簡報的待確認送去需求問答逐題回答（這裡的內容不清空）', on: { click: () => upgrade('grill') } }, '送去需求問答');
  const toSpecBtn = h('button', { title: '用這份簡報開需求規格的起始表單（這裡的內容不清空）', on: { click: () => upgrade('spec') } }, '轉成需求規格');
  const fillBtn = h('button', { title: '貼進目前分頁的輸入列，不自動送出', on: { click: () => fill() } }, '填入目前對話');
  const newBtn = h('button.primary', { on: { click: use((t) => openNewConversation({ prefill: t })) } }, '開新對話帶入');
  const clearBtn = h('button', { title: '清空需求與結果', style: { marginRight: 'auto' }, on: { click: () => clearAsk() } }, '清除');
  S = { ac: null, src, model, goBtn, status, out, hint, clearBtn, copyBtn, toGrillBtn, toSpecBtn, fillBtn, newBtn, useBtns: [copyBtn, toGrillBtn, toSpecBtn, fillBtn, newBtn], brief: null };
  out.addEventListener('input', sync);
  src.addEventListener('keydown', (e) => { if (isModEnter(e)) { e.preventDefault(); gen(); } });
}

// footer：清除｜複製｜送去需求問答｜轉成需求規格｜填入目前對話｜開新對話帶入（升級按鈕只在有 brief 且目標插件開著時顯示，upgrade-map.js）
const BTN = { clear: 'clearBtn', copy: 'copyBtn', toGrill: 'toGrillBtn', toSpec: 'toSpecBtn', fill: 'fillBtn', new: 'newBtn' };
const footBtns = () => Object.values(BTN).map((k) => S[k]);

function sync() {
  const has = !!S.out.value.trim();
  for (const b of S.useBtns) b.disabled = !has || !!S.ac;
  S.fillBtn.disabled ||= !activeTab()?.alive;
  S.clearBtn.disabled = !!S.ac || (!has && !S.src.value.trim());
  const shown = new Set(vibeButtons({ hasBrief: !!S.brief, grillOn: plug.bg('grill.vibe-to-grill'), specOn: plug.bg('spec.vibe-to-spec') }));
  for (const [id, k] of Object.entries(BTN)) S[k].classList.toggle('hide', !shown.has(id));
  if (L || S.ac) S.ready = false;
  reportReq();
}
// 需求鈕（T-042 R6）：只經 bus 回報自己這一級（整理中＝working、關著時整理好＝ready），彙整與畫面在 app.js
const reportReq = () => bus.emit('req:status', { kind: 'vibe', working: !!S?.ac, ready: !!S?.ready });

function reset() {
  S.ac?.abort();
  S.src.value = ''; S.out.value = ''; S.status.textContent = ''; S.brief = null;
  S.out.classList.add('hide'); S.hint.classList.add('hide');
  S.goBtn.textContent = '整理';
  sync();
}

async function clearAsk() {
  if ((S.src.value.trim() || S.out.value.trim()) && !(await confirmBox('清除需求與整理結果？清掉就找不回來。', { danger: true, ok: '清除' }))) return;
  reset(); S.src.focus();
}

// 升級到下一段：topic／raw 用編輯後的文字，brief 用原始產出（D17、D26）；不清空這裡的內容
function upgrade(kind) {
  const t = S.out.value.trim();
  L?.close();
  if (kind === 'grill') openGrillRuns(grillPrefill(t, S.brief));
  else openSpec({ raw: t, brief: S.brief });
}

// 「填入目前對話」：brief 還有待確認、而且需求問答開著時先問（R10）；選直接填入＝和以前一樣貼進輸入列、清空
async function fill() {
  const t = S.out.value.trim();
  const q = fillQuestion(S.brief, plug.bg('grill.vibe-to-grill'));
  if (q) {
    const c = await askFill(q);
    if (c === 'grill') return upgrade('grill');
    if (c !== 'fill') return;
  }
  reset(); L?.close(); inject(t, { submit: false });
}
// 三選一：取消｜直接填入｜先去需求問答（primary）；關掉＝取消
function askFill(message) {
  return new Promise((resolve) => {
    let done = false;
    const D = openLayer({ title: '還有待確認', icon: 'circle-help', onClose: () => { if (!done) resolve(null); } });
    const pick = (v) => { done = true; D.close(); resolve(v); };
    D.body.append(h('div.msg', message));
    D.setFoot(h('button', { on: { click: () => pick(null) } }, '取消'), h('button', { on: { click: () => pick('fill') } }, '直接填入'), h('button.primary', { on: { click: () => pick('grill') } }, '先去需求問答'));
  });
}

async function gen() {
  if (S.ac) { S.ac.abort(); return; } // 整理中再按＝取消
  const text = S.src.value.trim();
  if (!text) { S.src.focus(); return; }
  const ac = S.ac = new AbortController();
  S.goBtn.textContent = '取消'; S.status.replaceChildren(withIcon('loader-circle', '整理中…（可以關掉去做別的，好了會通知）', 'spin')); sync();
  const t0 = Date.now();
  try {
    const r = await api.post('/api/vibe', { text, model: S.model.value }, { signal: ac.signal });
    if (!r.ok) throw new Error(r.error || '整理失敗');
    if (r.note) toast(r.note, { ms: 5000 }); // 背景工作的退路：「由 X 執行（Y 不支援這項）」（#116）
    S.out.value = r.text; S.brief = r.brief || null; S.out.classList.remove('hide'); S.hint.classList.remove('hide');
    S.status.replaceChildren(withIcon('check', `${((Date.now() - t0) / 1000).toFixed(1)} 秒`, 'ok'));
    if (!L) { S.ready = true; toast('需求簡報整理好了，按頂列的「需求」查看', { ms: 6000, fn: () => lazyCall('vibe', 'openVibe') }); } // 點了直接開（不記使用計數：接回不算新的一次）
  } catch (e) {
    S.status.textContent = e.name === 'AbortError' ? '已取消' : '';
    if (e.name !== 'AbortError') toast('需求簡報整理失敗：' + e.message, { err: true, ms: 5000 });
  } finally {
    if (S.ac === ac) { S.ac = null; S.goBtn.textContent = S.out.value ? '重新整理' : '整理'; }
    sync();
  }
}

// 插件開關切換：升級按鈕跟著出現／消失
bus.on('plugins-changed', () => { if (S) sync(); });

export function openVibe(initial = '') {
  if (!S) build();
  if (L) { S.src.focus(); return; }
  if (initial && !S.ac) S.src.value = initial;
  L = openLayer({ title: '需求簡報', icon: 'sparkles', cls: 'vibe', onClose: () => { L = null; sync(); } });
  L.body.append(S.src, h('div.vb-row', h('label', '模型'), S.model, S.goBtn, S.status), S.hint, S.out);
  L.setFoot(...footBtns());
  sync();
  setTimeout(() => (S.out.value ? S.out : S.src).focus(), 0);
}
