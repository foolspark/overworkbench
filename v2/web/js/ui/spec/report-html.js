// ui/spec/report-html.js — 報告（report）子系統的純 HTML 片段：步驟卡片產出裡的鍵值表、清單、表格、通過標記、程式檢查清單、執行紀錄列。
// 只由 ui/spec.js 引用（T-040 R9）；所有外部文字都經 esc() 跳脫（ul 的項目由呼叫端先跳脫）。
import { iconHtml } from '../../util.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const list = (a) => (Array.isArray(a) ? a : []);

export const logLine = (l) => `<div class="${esc(l.kind)}" title="${esc(l.text)}">${esc(l.text)}</div>`;
export const kv = (rows) => `<dl class="kv">${rows.filter((x) => x[1] !== undefined && x[1] !== '').map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
export const ul = (items) => (items.length ? `<ul class="plain">${items.map((x) => `<li>${x}</li>`).join('')}</ul>` : '<div class="empty">（無）</div>');
export const table = (head, rows) => (rows.length ? `<table><thead><tr>${head.map((x) => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((x) => `<td>${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '<div class="empty">（無）</div>');
export const mark = (ok, warn = false) => (ok ? (warn ? iconHtml('triangle-alert', 'warn') : iconHtml('circle-check', 'ok')) : iconHtml('circle-x', 'danger'));
export const lintList = (lint) => ul(list(lint).map((x) => `${mark(x.ok, x.warn)} ${esc(x.item)}${x.note ? `：${esc(x.note)}` : ''}`));
