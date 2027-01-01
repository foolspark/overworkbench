// util.js — DOM 與小工具
import { leave } from './leave.js';
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// h('div.cls#id', {title, on:{click}}, ...children)：建立元素；字串子節點一律當文字（不解析 HTML）
export function h(sel, attrs, ...kids) {
  const [tag, ...rest] = sel.split(/(?=[.#])/);
  const el = document.createElement(tag || 'div');
  for (const r of rest) { if (r[0] === '.') el.classList.add(r.slice(1)); else el.id = r.slice(1); }
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'class') el.className += ' ' + v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = (c) => { if (c == null || c === false) return; if (Array.isArray(c)) c.forEach(add); else el.append(c instanceof Node ? c : String(c)); };
  kids.forEach(add);
  return el;
}

// 快捷鍵文字：macOS 的修飾鍵是 Cmd（keys.js 本來就 ctrlKey／metaKey 都收）。看「這個瀏覽器所在的電腦」，
// 不是 S.platform（那是伺服器所在的電腦，手機／遠端裝置會不同）。只放純文字（Shift 這類鍵不用符號，no-emoji 測試會擋）。
export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
export const keyHint = (s, mac = IS_MAC) => (mac ? String(s).replace(/Ctrl/g, 'Cmd') : String(s));
// 按了「確認／送出」那組鍵：Windows 是 Ctrl+Enter，macOS 習慣 Cmd+Enter（兩個都收，不管顯示哪個）
export const isModEnter = (e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey);

// fn（選用，T-042）：帶了這則可點（自己設 pointer-events:auto，#toasts 容器仍是 none），點一下呼叫 fn 一次並移除；沒帶照舊點不到
export function toast(msg, { err = false, ms = 2600, fn = null } = {}) {
  const t = h('div.toast', { class: err ? 'err' : '' }, msg);
  if (typeof fn === 'function') {
    t.style.pointerEvents = 'auto'; t.style.cursor = 'pointer';
    t.addEventListener('click', () => { if (t.dataset.clicked) return; t.dataset.clicked = '1'; t.remove(); fn(); });
  }
  $('#toasts').append(t);
  setTimeout(() => leave(t, 'base'), ms);
}

// 優先用隱藏 textarea + execCommand（同步、回傳真實成敗）；clipboard.writeText 在視窗失焦時會 resolve 卻沒寫入，只當退路
export function copyText(s) {
  if (!s) return false;
  try {
    const ta = h('textarea', { readonly: true, style: { position: 'fixed', top: '-9999px', opacity: '0' } });
    ta.value = s; document.body.append(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove();
    if (ok) return true;
  } catch { /* */ }
  try { navigator.clipboard?.writeText(s); } catch { /* */ }
  return false;
}

export function ago(ms) {
  if (!ms) return '';
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return '剛剛';
  if (s < 3600) return Math.floor(s / 60) + ' 分鐘前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小時前';
  if (s < 86400 * 7) return Math.floor(s / 86400) + ' 天前';
  const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()}`;
}

export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
export const isElectron = /Electron/i.test(navigator.userAgent);

export function matchAll(hay, q) {
  const terms = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const s = String(hay || '').toLowerCase();
  return terms.every((t) => s.includes(t));
}

// SVG 圖示（Lucide sprite，伺服器把 icons.svg 內嵌進 index.html；名稱見 tools/icons.mjs 的 NAMES）。
// 顏色一律 currentColor（跟著文字色／主題走）；cls 可加語意色 ok／warn／danger／accent、fill（實心＝啟用狀態）、spin（轉圈）。
// 找不到的名稱退回 puzzle。畫不了 SVG 的地方（<option>、title、原生對話框、終端）直接只放文字。
const SVG_NS = 'http://www.w3.org/2000/svg';
const iconId = (name) => (document.getElementById('i-' + name) ? name : 'puzzle');
export function icon(name, cls = '') {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('class', ('ic ' + cls).trim());
  s.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS(SVG_NS, 'use');
  u.setAttribute('href', '#i-' + iconId(name));
  s.append(u);
  return s;
}
// 給用 HTML 字串組畫面的地方（spec.js）；name／cls 只能是程式內的常數
export const iconHtml = (name, cls = '') => `<svg class="ic${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#i-${iconId(name)}"/></svg>`;
// HTML 字串版的圖示＋文字；html 必須已經 escape 過
export const withIconHtml = (name, html, cls = '') => `<span class="il">${iconHtml(name, cls)}${html}</span>`;
// 圖示＋文字（間距、垂直置中由 .il 處理）
export const withIcon = (name, text, cls = '') => h('span.il', icon(name, cls), text);
