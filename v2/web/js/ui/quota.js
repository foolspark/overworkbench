// quota.js — 資訊欄的「用量額度」卡片（插件 quota，#57）。資料只有伺服器解析後的百分比與時間，沒有 token。
// 資訊欄開著時查（右欄開著、頁面在前景；切換脈絡頁籤不影響查詢時機，D10）；伺服器有快取（成功 60 秒），讀憑證失敗後只有按重新整理才再讀。
// 卡片是同一個 DOM 節點：資訊欄重畫時整塊搬過去，資料回來時只換卡片內容，不必整欄重畫。
import { h, icon, withIcon } from '../util.js';
import { api, bus } from '../api.js';
import { plug, curAgent } from '../store.js';
import { isMobile } from '../mobile.js';
import { resetText, agoText, etaText, moneyText, barClass, planLabel } from '../quota-view.js';

const box = h('div.quota');
let res = null, busy = false, seq = 0, timer = null, last = null; // last：lastQuota() 讀的最後一筆摘要

const visible = () => document.visibilityState === 'visible' && (isMobile() ? document.body.classList.contains('m-insp') : !document.body.classList.contains('no-insp'));

export async function loadQuota({ force = false } = {}) {
  if (!plug.on('quota.quota')) { res = null; seq++; draw(); return; }
  if (!force && !visible()) return;
  const my = ++seq; busy = true; draw();
  const agent = curAgent();
  let r = null;
  try { r = await (force ? api.post('/api/quota/refresh') : api.get('/api/quota')); } catch { /* 連不到伺服器（手機遠端斷線）：當作沒有資料 */ }
  if (my !== seq) return;
  busy = false; res = r && r.ok ? r : null; draw();
  const pcts = (res?.data?.rows || []).map((x) => x.percent).filter(Number.isFinite);
  if (pcts.length) last = { agent, pct: Math.round(Math.max(...pcts)), at: res.fetchedAt ?? Date.now() };
}

// 最後一筆已載入的額度摘要（T-041 R7）：只讀模組內存的值、不發請求；agent 不同回 null。pct＝各列裡最高的百分比
export function lastQuota(agent) {
  return last && agent && last.agent === agent ? { ...last } : null;
}

const pctText = (p) => `${Math.round(p)}%`;
const bar = (p, cls) => h('div.bar', { class: cls }, h('i', { style: { width: Math.min(100, p) + '%' } }));

function row(r) {
  const now = Date.now();
  const sub = [resetText(r.resetsAt, now), r.share != null && `Up to ${r.share}% of your weekly limit`].filter(Boolean).join('・');
  return h('div.qrow',
    h('div.qh', h('span.ql', r.label), h('span.qp', pctText(r.percent))),
    bar(r.percent, barClass(r)),
    sub && h('div.kv', sub),
    r.eta && h('div.kv.qeta', etaText(r.eta, now)));
}

function money(title, m) {
  return h('div.qrow', h('div.qh', h('span.ql', title), h('span.qp', moneyText(m))),
    m.percent != null && bar(m.percent, barClass({ percent: m.percent })));
}

function draw() {
  if (!plug.on('quota.quota')) return box.replaceChildren();
  const d = res?.data;
  const head = h('h3.qhead', withIcon('gauge', '用量額度'), d?.plan && h('span.qplan', planLabel(d.plan)), h('span.qsp'),
    h('button.icon', { title: '重新整理', 'aria-label': '重新整理用量額度', disabled: busy, on: { click: () => loadQuota({ force: true }) } }, icon(busy ? 'loader-circle' : 'refresh-cw', busy ? 'spin' : '')));
  const body = [];
  if (d) {
    if (d.notice) body.push(h('div.qnote', withIcon('triangle-alert', d.notice, 'warn')));
    body.push(...d.rows.map(row));
    if (!d.rows.length && !d.notice) body.push(h('div.kv', '這個方案沒有回報額度'));
    if (d.extra) body.push(money('額外用量', d.extra));
    if (d.spend) body.push(money('花費', d.spend));
    if (d.breakdown) body.push(h('div.kv', '本週用在：' + d.breakdown.map((x) => `${x.label} ${pctText(x.percent)}`).join('・')));
  }
  // 狀態列：成功時寫「更新於」；其他狀態（空狀態、過期、逾時）寫原因，保留上次的數字時加「N 分鐘前」
  const now = Date.now();
  if (!res) body.push(h('div.kv', busy ? '讀取中…' : '開啟脈絡時會查詢額度'));
  else if (res.state === 'ok') body.push(h('div.kv.qstat', `更新於 ${agoText(res.fetchedAt, now)}`));
  else body.push(h('div.kv.qstat', [res.message, d && res.fetchedAt && `（顯示的是 ${agoText(res.fetchedAt, now)}的數字）`].filter(Boolean).join('')));
  box.replaceChildren(head, ...body);
}

// 資訊欄要畫卡片時拿這個節點（插件沒開回 null）
export function quotaCard() {
  if (!plug.on('quota.quota')) return null;
  if (!box.childNodes.length) draw();
  return box;
}

export function wireQuota() {
  bus.on('plugins-changed', () => loadQuota());
  bus.on('agent', () => { res = null; loadQuota(); }); // claude 與 codex 各有各的額度（server 看 x-cc-agent）：換分頁先清掉舊數字再查；gemini 不在 manifest 的 agents 上，plug.on 為假會清空
  document.addEventListener('visibilitychange', () => { if (visible()) loadQuota(); });
  // 資訊欄打開（桌面 no-insp 拿掉、手機 m-insp 加上）就查一次
  let was = visible();
  new MutationObserver(() => { const v = visible(); if (v && !was) loadQuota(); was = v; }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  clearInterval(timer);
  timer = setInterval(() => { if (visible()) loadQuota(); else if (res) draw(); }, 15000); // 伺服器快取 60 秒，這裡只是讓「N 分鐘前」與到期後的重查跟上
  loadQuota();
}
