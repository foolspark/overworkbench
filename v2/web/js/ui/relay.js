import { h, icon, toast, keyHint, isModEnter } from '../util.js';
import { api, bus, wsSend, wsOpen } from '../api.js';
import { T, tabTitle, adoptTab, isShell } from '../tabs.js';
import { agentBadge } from '../agentbadge.js';
import { S } from '../store.js';
import { waitingTitle } from '../livestate-map.js';
import { injectPlan } from '../tui-map.js';
import { cleanText, relayMessage, relayTargets, relayMode, lastReply, lastSender, defaultTarget, deliverSteps } from '../relay-map.js';
import { openLayer, closeAllLayers } from './layer.js';

const ACK_TIMEOUT_MS = 4000;
const REFUSED = { waiting: '正在等你授權或回答，先處理完再傳', gone: '已經關閉了', offline: '沒有回應，請確認訊息有沒有送到' };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const statusText = (term) => ({ idle: '閒置', busy: '執行中', waiting: waitingTitle(term.live) })[term.live?.status] || '';
const projectOf = (term) => S.byId.get(term.sessionId)?.project || String(term.cwd || '').split(/[\\/]/).filter(Boolean).pop() || '';

async function openTerms() {
  const r = await api.get('/api/conversations');
  if (!r.ok) throw new Error(r.error || '讀取對話清單失敗');
  return r.terms;
}

async function messagesOf(tab) {
  if (isShell(tab) || !tab.sessionId) return [];
  const r = await api.get(`/api/conversations/${tab.sessionId}/messages`);
  return r.ok ? r.messages : [];
}

let refSeq = 0;
// 連線沒開著就直接當成沒回應：進了離線佇列的步驟在逾時之後、重連時才送出，使用者已經看到失敗又重試會送兩次
function writeStep(id, d) {
  if (!wsOpen()) return Promise.resolve('offline');
  return new Promise((resolve) => {
    const ref = `relay-${++refSeq}`;
    const finish = (refused) => { clearTimeout(timer); off(); resolve(refused); };
    const off = bus.on('ws:relayed', (m) => { if (m.ref === ref) finish(m.refused); });
    const timer = setTimeout(finish, ACK_TIMEOUT_MS, 'offline');
    wsSend({ t: 'relay', ref, id, d });
  });
}

function toastWithJump(message, id, opts) {
  const jump = () => { closeAllLayers(); adoptTab(id); };
  toast(h('span', message, ' ', h('button.relay-jump', { on: { click: jump } }, '切過去看')), { ms: 6000, ...opts });
}

// 填入也走 relay（伺服器的等待守門），不經 inject 的一般輸入：切過去的期間變成 waiting 就不寫，也不報「已填入」
async function fillAndShow(id, title, message, tui) {
  const tab = await adoptTab(id);
  if (!tab) { toast(`「${title}」已經關閉了`, { err: true }); return false; }
  const refused = await deliverSteps(injectPlan(message, tui, { submit: false }), (d) => writeStep(id, d), sleep);
  if (refused) { toast(`沒有填入「${title}」：${REFUSED[refused]}`, { err: true }); return false; }
  Object.assign(tab, { draft: true, lastIn: '' });
  tab.term?.focus();
  toast(`已填入「${title}」，看過畫面後按 Enter 送出`, { ms: 6000 });
  return true;
}

async function deliver(id, message) {
  const term = relayTargets(await openTerms()).find((t) => t.id === id);
  if (!term) { toast('這個對話已經關閉了', { err: true }); return false; }
  const title = tabTitle(term);
  const local = T.tabs.find((t) => t.id === id);
  const mode = relayMode({ live: term.live, tui: term.tui, draft: local?.draft });
  if (mode === 'fill') return fillAndShow(id, title, message, term.tui);
  const refused = mode === 'blocked' ? 'waiting' : await deliverSteps(injectPlan(message, term.tui, { draft: local?.draft }), (d) => writeStep(id, d), sleep);
  if (refused) { toastWithJump(`沒有傳給「${title}」：${REFUSED[refused]}`, id, { err: true }); return false; }
  if (local) Object.assign(local, { draft: true, lastIn: '' });
  toastWithJump(`已傳給「${title}」`, id);
  return true;
}

export async function openRelay(source, selection) {
  let targets, messages;
  try {
    const [terms, history] = await Promise.all([openTerms(), messagesOf(source)]);
    targets = relayTargets(terms, source.id);
    messages = history;
  } catch (e) { toast(String(e.message || e), { err: true }); return; }
  if (!targets.length) { toast('沒有其他開著的對話，先開好要傳過去的那一個'); return; }

  let chosen = defaultTarget(targets, lastSender(messages), tabTitle);
  let sending = false;
  const L = openLayer({ title: '傳給…', icon: 'send', cls: 'relay' });
  const list = h('div.relay-list', { role: 'radiogroup', 'aria-label': '要傳給哪個對話' });
  const field = h('textarea', { placeholder: '要傳過去的內容', 'aria-label': '要傳過去的內容' });
  field.value = cleanText(selection) || lastReply(messages);
  const sendButton = h('button.primary', { on: { click: () => send() } }, keyHint('傳送（Ctrl+Enter）'));

  const refresh = () => {
    for (const row of list.children) {
      const on = row.dataset.id === chosen;
      row.classList.toggle('on', on);
      row.setAttribute('aria-checked', String(on));
    }
    sendButton.disabled = sending || !chosen || !cleanText(field.value);
  };
  const send = async () => {
    if (sendButton.disabled) return;
    sending = true; refresh();
    let done = false;
    try { done = await deliver(chosen, relayMessage(tabTitle(source), field.value)); }
    catch (e) { toast(String(e.message || e), { err: true }); }
    sending = false; refresh();
    if (done) L.close();
  };

  list.append(...targets.map((term) => h('button.relay-row', { role: 'radio', dataset: { id: term.id }, on: { click: () => { chosen = term.id; refresh(); } } },
    agentBadge(term.agent), h('span.relay-title', tabTitle(term)), h('span.dim', [projectOf(term), statusText(term)].filter(Boolean).join('・')), icon('check'))));
  field.addEventListener('input', refresh);
  L.el.addEventListener('keydown', (e) => { if (isModEnter(e) && !e.isComposing) { e.preventDefault(); send(); } });
  L.body.append(list, field);
  L.setFoot(h('button', { on: { click: () => L.close() } }, '取消'), sendButton);
  refresh();
  setTimeout(() => field.focus(), 0);
}
