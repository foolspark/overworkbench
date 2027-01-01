// api.js — REST（帶 token）＋單一多工 WebSocket（自動重連）＋事件匯流排
import { wsUrl } from './wsurl.js';

const TOKEN = document.querySelector('meta[name="cc-token"]').content;

// 目前分頁的 agent（#80）：每個 REST 請求帶 x-cc-agent，伺服器的插件閘門據此回 unsupported（core/agents/gate.js）。
// 來源由 store.js 註冊（api.js 不能 import store.js：會循環）；沒註冊或回空值就不帶，伺服器不做 agent 判斷。
let agentSource = () => null;
export const setAgentSource = (fn) => { agentSource = fn; };

// opts.agent：這一個請求改報指定的 agent（側欄對某個對話按的動作要報那個對話的 agent，不是作用中分頁的）；null＝這次不帶
async function req(method, path, body, { signal, agent: only } = {}) {
  const agent = only !== undefined ? only : agentSource();
  const r = await fetch(path, {
    method, signal, headers: { 'x-cc-token': TOKEN, ...(agent ? { 'x-cc-agent': agent } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let j; try { j = await r.json(); } catch { j = { ok: false, error: `HTTP ${r.status}` }; }
  if (r.status === 409) return { ...j, conflict: true };
  return j;
}
export const api = { get: (p, opts) => req('GET', p, undefined, opts), post: (p, b = {}, opts) => req('POST', p, b, opts), put: (p, b = {}, opts) => req('PUT', p, b, opts) };
export async function uploadImage(blob) {
  try {
    const r = await fetch('/api/paste-image', { method: 'POST', headers: { 'x-cc-token': TOKEN, 'content-type': blob.type }, body: blob });
    if (!r.ok) return { ok: false, error: `HTTP ${r.status}` };
    return await r.json();
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}

// 一般檔案（影片、PDF 等）：原始位元組上傳，檔名放 header（伺服器 core/upload.js 會清理）
export async function uploadFile(file) {
  try {
    const r = await fetch('/api/upload-file', { method: 'POST', headers: { 'x-cc-token': TOKEN, 'content-type': 'application/octet-stream', 'x-cc-name': encodeURIComponent(file.name || '') }, body: file });
    const j = await r.json().catch(() => null);
    return j || { ok: false, error: `HTTP ${r.status}` };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}

const listeners = new Map();
export const bus = {
  on(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); return () => listeners.get(type).delete(fn); },
  emit(type, data) { for (const fn of listeners.get(type) || []) { try { fn(data); } catch (e) { console.error(type, e); } } },
};

// 這一頁的識別：Ctrl+R、斷線重連後不變（sessionStorage）。多個前端共用一個終端時，伺服器靠它認出「owner 那一頁換了一條連線」（#49）。
// 讀寫失敗（隱私模式）就用這次載入的亂數：功能照常，只是重新整理後要再操作一次才拿回尺寸。
const VIEW = (() => {
  const mk = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
  try { let v = sessionStorage.getItem('cc2.view'); if (!v) { v = mk(); sessionStorage.setItem('cc2.view', v); } return v; } catch { return mk(); }
})();

// 伺服器推送一律轉成 bus 事件 'ws:<t>'；斷線指數退避重連
let ws = null, backoff = 500, queue = [];
export const wsSend = (m) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); else queue.push(m); };
// 連線開著嗎：不能等重連才送的訊息（relay 的每一步）先問這個，沒開就不送、不進佇列
export const wsOpen = () => !!ws && ws.readyState === 1;
export function connect() {
  ws = new WebSocket(wsUrl(location, TOKEN));
  ws.onopen = () => { backoff = 500; ws.send(JSON.stringify({ t: 'hi', view: VIEW })); const q = queue; queue = []; q.forEach(wsSend); bus.emit('ws-open'); };
  ws.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch { return; } bus.emit('ws:' + m.t, m); };
  ws.onclose = () => { bus.emit('ws-close'); setTimeout(connect, backoff); backoff = Math.min(backoff * 2, 8000); };
}
