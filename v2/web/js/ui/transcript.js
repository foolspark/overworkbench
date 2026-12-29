// transcript.js — 全文檢視（任何生命週期都能看；已歸檔的對話在這裡還原）
import { h, icon, withIcon } from '../util.js';
import { linkedText } from '../chat-links.js';
import { api } from '../api.js';
import { openLayer } from './layer.js';
import { openConversation } from '../tabs.js';

// 核對表（| 編號 | 證據 | 判定 |）：含判定符號的表格列上底色，其餘文字原樣
const VERDICT = [['❌', 'fail'], ['⏳', 'wait'], ['⏭', 'skip'], ['✅', 'ok']]; // emoji-ok：比對 Claude 回覆內容裡的判定符號
const linkText = (text) => linkedText(text, (href) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, href));
function withVerdicts(text) {
  if (!/[✅⏳⏭❌]/u.test(text)) return linkText(text); // emoji-ok：同上
  return text.split('\n').map((ln, i, a) => {
    const v = /^\s*\|.*\|\s*$/.test(ln) && VERDICT.find(([e]) => ln.includes(e));
    const nl = i < a.length - 1 ? '\n' : '';
    return v ? [h('span.vrow', { class: 'v-' + v[1] }, linkText(ln)), nl] : linkText(ln + nl);
  });
}

export async function openTranscript(c, q = '') {
  const { lifecycle } = await import('./sidebar.js');
  const L = openLayer({ title: c.title, wide: true });
  const find = h('input', { type: 'search', placeholder: '在此對話中尋找…', value: q, style: { width: '220px' } });
  const pos = h('span.dim', '');
  const prev = h('button', { title: '上一個', 'aria-label': '上一個' }, icon('chevron-left')), next = h('button', { title: '下一個', 'aria-label': '下一個' }, icon('chevron-right'));
  const acts = c.state === 'recent'
    ? [h('button.primary', { on: { click: () => { L.close(); openConversation(c); } } }, withIcon('play', '開啟對話'))]
    : [h('button.primary', { on: { click: async () => { await lifecycle(c, 'restore'); L.close(); } } }, withIcon('archive-restore', '還原到一般對話'))];
  L.setFoot(h('span.dim', { style: { marginRight: 'auto' } }, `${c.project}　${c.state === 'archived' ? '（已歸檔）' : ''}`), find, prev, pos, next, ...acts);
  L.body.append(h('div.dim', '載入中…'));
  const r = await api.get(`/api/conversations/${c.id}/messages`);
  if (!r.ok) { L.body.replaceChildren(h('div.dim', r.error || '讀取失敗')); return; }
  const els = r.messages.map((m) => h('div.tr-msg', { class: m.role },
    h('div.who', withIcon(m.role === 'user' ? 'user' : 'bot', `${m.role === 'user' ? '你' : 'Claude'}　${m.ts ? new Date(m.ts).toLocaleString('zh-TW', { hour12: false }) : ''}`)), m.role === 'user' ? linkText(m.text) : withVerdicts(m.text)));
  L.body.replaceChildren(...(els.length ? els : [h('div.dim', '（沒有文字訊息）')]));
  let hits = [], cur = -1;
  const run = () => {
    const ql = find.value.trim().toLowerCase();
    hits = []; els.forEach((el, i) => { const on = !!ql && r.messages[i].text.toLowerCase().includes(ql); el.classList.toggle('hit', on); if (on) hits.push(el); });
    cur = hits.length ? 0 : -1; go(0);
  };
  const go = (d) => {
    if (!hits.length) { pos.textContent = find.value ? '0' : ''; return; }
    cur = (cur + d + hits.length) % hits.length; pos.textContent = `${cur + 1}/${hits.length}`;
    hits[cur].scrollIntoView({ block: 'center' });
  };
  find.addEventListener('input', run);
  find.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey ? -1 : 1); } });
  prev.onclick = () => go(-1); next.onclick = () => go(1);
  if (q) run(); else L.body.scrollTop = L.body.scrollHeight;
}
