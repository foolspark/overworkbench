// feedback.js — 意見回報：白話回報 → AI 整理（可跳過）→ 預覽修改 → 開預填好的 GitHub Issue 頁，由使用者自己按送出。
// 關掉只是收起：內容與進行中的整理都留著；按「清除」才清空。送出後內容也留著（GitHub 頁沒送成功可以再開一次）。
import { h, toast, copyText, withIcon, keyHint, isModEnter } from '../util.js';
import { api } from '../api.js';
import { bgOk } from '../store.js';
import { openLayer, confirmBox } from './layer.js';

let S = null; // 跨開關保留的狀態與節點
let L = null;

function build() {
  const type = h('select', { title: '不確定就選自動判斷' }, h('option', { value: 'auto' }, '自動判斷'), h('option', { value: 'bug' }, '問題（壞掉、不如預期）'), h('option', { value: 'idea' }, '意見（想要的功能、建議）'));
  const src = h('textarea.fb-src', { placeholder: '用白話寫就好（' + keyHint('Ctrl+Enter') + ' 整理）\n問題：做了什麼 → 看到什麼 → 原本以為會怎樣；有錯誤訊息直接貼上\n意見：想要什麼、什麼時候會用到' });
  const goBtn = h('button.primary', { on: { click: () => gen() } }, 'AI 整理');
  const rawBtn = h('button', { title: '不經 AI，直接用上面的原文', on: { click: () => useRaw() } }, '直接用原文');
  const status = h('span.dim');
  const title = h('input.full', { type: 'text', placeholder: '標題（一句話講清楚）' });
  const body = h('textarea.fb-out', { spellcheck: false });
  const envOn = h('input', { type: 'checkbox', checked: true });
  const envPre = h('pre.fb-env');
  const logOn = h('input', { type: 'checkbox' });
  const logPre = h('pre.fb-env');
  const preview = h('div.fb-prev.hide',
    h('div.dim', '送出前可以直接修改；送出的內容就是你在這裡看到的。'), title, body,
    h('label.fb-envl', envOn, ' 附上環境資訊（幫助重現問題；路徑裡的使用者名稱已遮掉）'),
    h('details', h('summary.dim', '看會附上什麼'), envPre),
    h('label.fb-envl', logOn, ' 附上最近的日誌（App 記下的錯誤；路徑、使用者名稱與金鑰已遮掉）'),
    h('details', { on: { toggle: (e) => { if (e.target.open) loadLogs(); } } }, h('summary.dim', '看會附上的日誌'), logPre));
  const clearBtn = h('button', { style: { marginRight: 'auto' }, on: { click: () => clearAsk() } }, '清除');
  const copyBtn = h('button', { on: { click: () => toast(copyText(`# ${title.value}\n\n${body.value}`) ? '已複製' : '複製失敗') } }, '複製');
  const sendBtn = h('button.primary', { title: '開瀏覽器到預填好的 GitHub Issue 頁（需要 GitHub 帳號），你在那邊按送出', on: { click: () => send() } }, '到 GitHub 送出');
  S = { ac: null, type, src, goBtn, rawBtn, status, title, body, envOn, envPre, logOn, logPre, preview, clearBtn, copyBtn, sendBtn, repo: '' };
  src.addEventListener('keydown', (e) => { if (isModEnter(e)) { e.preventDefault(); gen(); } });
  for (const el of [src, title, body]) el.addEventListener('input', sync);
}

function sync() {
  const has = !!(S.title.value.trim() || S.body.value.trim());
  S.preview.classList.toggle('hide', !has);
  S.copyBtn.disabled = S.sendBtn.disabled = !has || !!S.ac;
  S.rawBtn.disabled = !!S.ac || !S.src.value.trim();
  S.clearBtn.disabled = !!S.ac || (!has && !S.src.value.trim());
}

function reset() {
  S.ac?.abort();
  S.src.value = ''; S.title.value = ''; S.body.value = ''; S.status.textContent = ''; S.type.value = 'auto';
  S.goBtn.textContent = 'AI 整理';
  sync();
}
async function clearAsk() {
  if ((S.src.value.trim() || S.body.value.trim()) && !(await confirmBox('清除回報內容？清掉就找不回來（已送出的在本機副本裡還有）。', { danger: true, ok: '清除' }))) return;
  reset(); S.src.focus();
}

function useRaw() {
  const t = S.src.value.trim(); if (!t) return;
  if (!S.title.value.trim()) S.title.value = t.split(/\r?\n/)[0].slice(0, 30);
  S.body.value = t; S.status.textContent = '';
  sync(); S.title.focus();
}

async function gen() {
  if (S.ac) { S.ac.abort(); return; } // 整理中再按＝取消
  if (!bgOk('feedback')) { useRaw(); return; } // 沒有 runner 做得到 AI 整理（#116）：直接用原文
  const text = S.src.value.trim();
  if (!text) { S.src.focus(); return; }
  const ac = S.ac = new AbortController();
  S.goBtn.textContent = '取消'; S.status.replaceChildren(withIcon('loader-circle', '整理中…', 'spin')); sync();
  try {
    const r = await api.post('/api/feedback/draft', { text, type: S.type.value }, { signal: ac.signal });
    if (!r.ok) throw new Error(r.error || '整理失敗');
    if (r.note) toast(r.note, { ms: 5000 }); // 背景工作的退路（#116）
    S.type.value = r.type; S.title.value = r.title; S.body.value = r.body;
    S.status.replaceChildren(withIcon('check', '整理好了，看一下「可以補充的資訊」，能補就補在上面再整理一次', 'ok'));
    if (!L) toast('回報整理好了，到設定 → 關於的「意見回報」查看', { ms: 6000 });
  } catch (e) {
    S.status.textContent = e.name === 'AbortError' ? '已取消' : '';
    if (e.name !== 'AbortError') toast('整理失敗：' + e.message + '（可以按「直接用原文」）', { err: true, ms: 6000 });
  } finally {
    if (S.ac === ac) { S.ac = null; S.goBtn.textContent = S.body.value ? '重新整理' : 'AI 整理'; }
    sync();
  }
}

async function send() {
  const type = S.type.value === 'auto' ? 'bug' : S.type.value;
  const r = await api.post('/api/feedback/submit', { type, title: S.title.value, body: S.body.value, original: S.src.value, env: S.envOn.checked, logs: S.logOn.checked });
  if (!r.ok) return toast('送出失敗：' + r.error, { err: true });
  if (r.truncated) copyText(r.full);
  if (!r.opened) copyText(r.url);
  toast(!r.opened ? '瀏覽器沒開成功，網址已複製，貼到瀏覽器打開後按「Submit new issue」'
    : r.truncated ? '內容太長，已複製到剪貼簿：在 GitHub 頁的內容欄 ' + keyHint('Ctrl+V') + ' 貼上，再按「Submit new issue」'
    : '已開啟 GitHub：確認內容後按「Submit new issue」就送出了', { ms: 9000 });
}

export async function openFeedback() {
  if (!S) build();
  if (L) { S.src.focus(); return; }
  L = openLayer({ title: '回報問題／提供意見（測試功能）', icon: 'bug', cls: 'feedback', onClose: () => { L = null; } });
  L.body.append(
    h('div.dim.fb-intro', '寫下遇到的問題或想法，AI 會整理成開發者好讀的格式；最後在 GitHub 上由你自己按送出（需要 GitHub 帳號）。'),
    h('div.fb-row', h('label', '類型'), S.type), S.src, h('div.fb-row', S.goBtn, S.rawBtn, S.status), S.preview);
  L.setFoot(S.clearBtn, S.copyBtn, S.sendBtn);
  S.goBtn.classList.toggle('hide', !bgOk('feedback')); // 背景工作沒有 runner 做得到：只留「直接用原文」（#116）
  sync();
  setTimeout(() => (S.body.value ? S.body : S.src).focus(), 0);
  const r = await api.get('/api/feedback/env');
  if (r.ok) { S.envPre.textContent = r.env.map(([k, v]) => `${k}：${v}`).join('\n') + `\n\n送到：github.com/${r.repo}/issues\n本機副本：${r.dir}`; }
}

// 最近的日誌（CC-65）：展開時才讀，內容就是勾選後會附上的那些（伺服器端再取一次最新的）
async function loadLogs() {
  const r = await api.get('/api/feedback/logs');
  S.logPre.textContent = r.ok ? (r.lines.length ? r.lines.slice(-200).join('\n') :'（目前沒有日誌）') : '讀不到日誌';
}
