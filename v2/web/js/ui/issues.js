// issues.js — 待辦（各工作目錄的 ISSUES.md）與「接續」的呈現
import { h, toast, copyText, icon, withIcon, keyHint } from '../util.js';
import { api, bus } from '../api.js';
import { S, loadIssues, dirKey, plug } from '../store.js';
import { lazyCall } from '../lazy.js';
import { openLayer, menu, ask } from './layer.js';
import { T, activeTab, activate, inject, startConversation, openConversation, tabTitle, tabOf } from '../tabs.js';
import { optLabel, isAnsweredOpt, fmtHoTime } from '../handoff-map.js';
import { BIG_CTX, pickTarget, pickResume, resumePrefill } from '../sendto-map.js';
import { LIMITS } from '../home-map.js';

export const ST = {
  todo: { sym: '[ ]', label: '待辦' }, doing: { sym: '[~]', label: '進行中' }, wait: { sym: '[?]', label: '等待／待決定' },
  done: { sym: '[x]', label: '完成' }, cancel: { sym: '[-]', label: '取消' },
};
const OPEN = new Set(['todo', 'doing', 'wait']);
const OWNER = { me: '我', claude: 'Claude', ext: '外部', other: '未指定' };
const OWNER_SHORT = { me: '我', claude: 'C', ext: '外', other: '?' };
const KINDS = ['bug', '決策', '執行', '回報', '驗證', '文件'];
const KIND_CLS = { bug: 'bug', 決策: 'decide', 執行: 'exec', 回報: 'report', 驗證: 'verify', 文件: 'doc' };
const PRIO_CLS = { 高: 'p-hi', 中: 'p-mid' };

export const issuesFor = (dir) => (dir ? S.issues.get(dirKey(dir)) || null : null);
const sameDir = (a, b) => !!a && !!b && dirKey(a) === dirKey(b);
const tabDir = (t) => S.byId.get(t.sessionId)?.projectCwd || t.cwd;
const currentConv = () => { const t = activeTab(); return t && t.sessionId ? S.byId.get(t.sessionId) || null : null; };

// 反引號內容 → 可點擊複製的 code（檔案、指令）
export function rich(s) {
  const out = []; const re = /`([^`\n]+)`/g; let last = 0, m;
  s = String(s || '');
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    const code = m[1];
    out.push(h('code.cp', { title: '點一下複製', on: { click: (e) => { e.stopPropagation(); const ok = copyText(code); toast(ok ? '已複製：' + code : '複製失敗', { err: !ok }); } } }, code));
    last = re.lastIndex;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

const ownerText = (x) => (x.owner === 'ext' && x.ownerName ? `外部：${x.ownerName}` : OWNER[x.owner]);
export const ownerChip = (x) => (x.owner ? h('span.ichip', { class: 'o-' + x.owner }, ownerText(x)) : null);
const kindChip = (x) => (x.kind ? h('span.ichip', { class: 'k-' + (KIND_CLS[x.kind] || 'other') }, x.kind) : null);
const statusSym = (x, onClick) => h(onClick ? 'button.ist' : 'span.ist', { class: 's-' + x.status, title: ST[x.status].label + (onClick ? '（點一下改狀態）' : ''), on: onClick ? { click: onClick } : null }, ST[x.status].sym);

export function badges(s, { full = false, onClick = null } = {}) {
  if (!s || !s.open) return null;
  return h('span.ibadges', { class: onClick ? 'click' : '', title: `未完成 ${s.open}（點開待辦清單）`, on: onClick ? { click: onClick } : null },
    ['me', 'claude', 'ext', 'other'].filter((k) => s[k]).map((k) => h('span.ib', { class: 'o-' + k, title: `${OWNER[k]}：未完成 ${s[k]}` }, `${full ? OWNER[k] : OWNER_SHORT[k]} ${s[k]}`)));
}

// 側欄只放「卡在我身上」的數字：我負責、未完成，且有沒回答的待確認或優先為高／中
// 已回覆、或全自動開發已套用推薦（settled）的題不算要回覆；介面照樣收成一行可改答案
const pending = (it) => (it.asks || []).filter((q) => !q.answer && !q.settled).length;
const needsMe = (it) => it.owner === 'me' && OPEN.has(it.status) && (pending(it) > 0 || it.priority === '高' || it.priority === '中');
export function myBadge(d, { onClick = null } = {}) {
  const n = d ? d.items.filter(needsMe).length : 0;
  if (!n) return null;
  return h('span.ibadges', { class: onClick ? 'click' : '', title: `要你處理 ${n}（待確認或高／中優先；點開待辦清單）`, on: onClick ? { click: onClick } : null },
    h('span.ib.o-me', String(n)));
}

// 伺服器寫入前重讀最新 ISSUES.md、只換那一行的符號
export async function setIssueStatus(dir, it, status) {
  const r = await api.post('/api/issues/status', { dir, id: it.id, status });
  if (!r.ok) return toast('改狀態失敗：' + r.error, { err: true });
  if (r.data) { S.issues.set(dirKey(r.data.dir), r.data); bus.emit('issues'); }
  toast(`${it.id} → ${ST[status].label}（已寫回 ISSUES.md）`);
}
function statusMenu(e, dir, it) {
  e.stopPropagation();
  menu(e.clientX, e.clientY, Object.entries(ST).map(([k, v]) => ({ label: `${v.sym}　${v.label}${k === it.status ? '　（目前）' : ''}`, disabled: k === it.status, fn: () => setIssueStatus(dir, it, k) })));
}

// 送出前給輸入框微調字句（Ctrl+Enter 送出）；取消或清空＝不送。設定關閉時直接送
export async function editBeforeSend(text, title = '確認要送出的內容') {
  if (S.settings.editBeforeSend === false) return text;
  const v = await ask({ title, input: text, multiline: true, ok: keyHint('送出（Ctrl+Enter）') });
  return v && v.trim() ? v.trim() : null;
}

// 對話目前的上下文用量（和用量徽章同一個來源）；拿不到＝未知，sendto-map 視為不大
async function usageOf(tab) {
  if (!tab?.sessionId) return null;
  const u = await api.get(`/api/conversations/${tab.sessionId}/usage`);
  return u.ok ? u : null;
}
const WHY = { big: (u) => `目前對話的上下文約 ${Math.round(u.tokens / 1000)}k tokens，超過 ${BIG_CTX / 1000}k，建議開新對話。`, other: () => '這件工作不在目前對話的待辦裡，建議開新對話。' };

// 送出前確認（CC-77）：選送去哪（可點選項，預設＝pick 的建議）＋微調文字。texts：{ current, new }，切換選項時文字沒改過就跟著換。
// 同目錄沒有開著的對話只問文字；設定關掉「送出前確認」時直接照建議送。回傳 { where, text }｜null
async function confirmSend({ title, tab, pick, usage, texts }) {
  if (!tab) { const text = await editBeforeSend(texts.new, title); return text && { where: 'new', text }; }
  let sel = pick.target;
  if (S.settings.editBeforeSend === false) return { where: sel, text: texts[sel] };
  const opts = [['new', 'plus', '開新對話'], ['current', 'play', `在目前對話「${tabTitle(tab)}」`]];
  const box = h('div', { style: { marginTop: '10px' } });
  const paint = () => box.replaceChildren(
    pick.target === 'new' && WHY[pick.reason] ? h('div.dim', { style: { fontSize: '12px', marginBottom: '6px' } }, WHY[pick.reason](usage)) : null,
    h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, opts.map(([k, ic, label]) => h('button.chip', { class: sel === k ? 'on' : '', on: { click: () => {
      const field = box.parentElement?.querySelector('textarea');
      if (field && field.value.trim() === texts[sel].trim()) field.value = texts[k];
      sel = k; paint();
    } } }, withIcon(ic, label + (k === pick.target ? '（建議）' : ''))))));
  paint();
  const v = await ask({ title, input: texts[sel], multiline: true, ok: keyHint('送出（Ctrl+Enter）'), extra: box });
  return v && v.trim() ? { where: sel, text: v.trim() } : null;
}
async function deliver(dir, tab, where, text, what) {
  if (where === 'current' && tab) {
    if (tab !== activeTab()) activate(tab.id);
    inject(text, { tab }); toast(`已交給「${tabTitle(tab)}」${what}`);
    return true;
  }
  const t = await startConversation({ cwd: dir, prefill: text });
  if (t) toast(`已在 ${issuesFor(dir)?.project || dir} 開新對話${what}`);
  return !!t;
}

// 注入到同目錄的對話：目前分頁優先 → 其他開著的分頁；那個對話上下文太大或這張 issue 不是它的 → 預設開新對話（確認框可改）
export async function handToClaude(dir, it) {
  const draft = [`處理 ${it.id}：${it.title}`, it.next && `下一步：${it.next}`, it.doneWhen && `完成判準：${it.doneWhen}`].filter(Boolean).join('。');
  return sendToDir(dir, it, draft, `交給 Claude：${it.id}`);
}
export async function sendToDir(dir, it, draft, title) {
  const act = activeTab();
  const tab = (act && act.alive && sameDir(tabDir(act), dir) ? act : T.tabs.find((t) => t.alive && sameDir(tabDir(t), dir))) || null;
  const usage = await usageOf(tab);
  const pick = pickTarget({ hasTab: !!tab, usage, issueId: it.id, convIssueIds: S.byId.get(tab?.sessionId)?.handoff?.issueIds });
  const r = await confirmSend({ title, tab, pick, usage, texts: { current: draft, new: draft } });
  return !!r && deliver(dir, tab, r.where, r.text, `處理 ${it.id}`);
}

// 依接續繼續（動作列／命令面板、接續卡片的「繼續」）：小對話照舊直接送進這個對話；
// 下一步是另一件工作（「開新對話處理 ABC-07」）或上下文太大 → 確認框預設開新對話，新對話的文字要自帶脈絡
export async function resumeHandoff(conv = currentConv(), fallbackText = '', { submit = true } = {}) {
  const tab = (conv && tabOf(conv.id)) || activeTab();
  const ho = conv?.handoff, st = ho?.step;
  const cur = resumeText(conv) || fallbackText;
  const dir = conv?.projectCwd || tab?.cwd;
  const usage = await usageOf(tab);
  const pick = pickResume({ usage, step: st });
  if (pick.target === 'current' || !dir || !tab) return inject(cur, { tab, submit });
  const task = st ? `${st.text}${st.doneWhen ? `（完成判準：${st.doneWhen}）` : ''}` : ho?.next;
  const fresh = pick.text || (task ? resumePrefill(ho, task) : cur);
  const r = await confirmSend({ title: '依接續繼續', tab, pick, usage, texts: { current: cur, new: fresh } });
  return !!r && deliver(dir, tab, r.where, r.text, '繼續接續的下一步');
}

// 只有下一步是 Claude 的事才回傳；要使用者回覆或自己做的，交給卡片上的回覆按鈕
export function resumeText(conv) {
  const st = conv?.handoff?.step;
  if (!st || st.owner === 'me' || !conv.handoff.structured) return null;
  // emoji-ok：送給 Claude 的文字，引用它實際寫的「📌 接續」標題
  return `請接著做上次「📌 接續」的下一步：${st.text}${st.doneWhen ? `（完成判準：${st.doneWhen}）` : ''}。先用一句話確認進度再動手。`; // emoji-ok：同上
}
export const actionText = (a) => (a.fill === 'handoff-step' && resumeText(currentConv())) || a.text;

const scroller = (el) => { for (let p = el?.parentElement; p; p = p.parentElement) if (p.scrollHeight > p.clientHeight && /auto|scroll/.test(getComputedStyle(p).overflowY)) return p; return null; };

// 選了什麼記在模組層，清單重繪（ISSUES.md 被改、切篩選）時不會丟
const picks = new Map(); // `${dir}|${id}` → Map(題號 → 答案)
const unfold = new Set(); // `${dir}|${id}|題號`：已回覆但使用者按了「改答案」展開的題
// 驗證題子行（T-005）：步驟句尾的「（驗證預期 n）」用強調色，和內文分開
function subText(s) {
  const m = s.match(/[（(]\s*驗證預期\s*[\d\s、,，]+?\s*[）)]\s*$/);
  return m ? [rich(s.slice(0, m.index)), h('span.iq-ref', m[0])] : rich(s);
}
function askPanel(dir, it, after) {
  const key = `${dirKey(dir)}|${it.id}`;
  const got = picks.get(key) || new Map(); picks.set(key, got);
  const box = h('div.iask');
  // 重繪會換掉被點的按鈕：記住外層捲動位置，畫完放回去，避免跳回最上方
  const draw = () => { const sc = scroller(box), top = sc?.scrollTop; paint(); if (sc) sc.scrollTop = top; };
  const paint = () => {
    const send = h('button.primary', { disabled: !got.size, on: { click: async () => {
      const lines = it.asks.map((q, i) => got.has(i) && `${i + 1}. ${q.text.length > 40 ? q.text.slice(0, 40) + '…' : q.text} → ${got.get(i)}`).filter(Boolean);
      const miss = it.asks.length - got.size;
      if (await sendToDir(dir, it, `回覆 ${it.id} 的待確認：\n${lines.join('\n')}${miss ? `\n（其餘 ${miss} 題先不回）` : ''}`, `回覆 ${it.id}`)) { picks.delete(key); after?.(); }
    } } }, got.size ? `送出回覆（${got.size}／${it.asks.length}）` : '選好再送出');
    box.replaceChildren(h('div.iask-h', withIcon('circle-help', `待確認 ${pending(it)} 題${pending(it) < it.asks.length ? `（另 ${it.asks.length - pending(it)} 題已回覆或已套用，可改答案）` : ''}`)), ...it.asks.map((q, i) => {
      const cur = got.get(i), other = cur != null && !q.options.includes(cur);
      const pick = (v) => { if (got.get(i) === v) got.delete(i); else got.set(i, v); draw(); };
      const write = async (prefix) => {
        const v = await ask({ title: `第 ${i + 1} 題：自己寫答案`, input: other ? cur : prefix, multiline: true, ok: '確定' });
        if (v && v.trim()) { got.set(i, v.trim()); draw(); }
      };
      // 「C 照你另外指定」這類選項＝要自己寫內容，點了直接開輸入框
      const free = (o) => /另外指定|自己寫|自訂|其他/.test(o);
      const chip = (o) => h('button.chip', { class: [cur === o ? 'on' : '', o === q.defOpt ? 'def' : '', isAnsweredOpt(o, q.answerOpt) ? 'was' : ''].join(' '),
        title: [o === q.defOpt && '預設：' + q.def, isAnsweredOpt(o, q.answerOpt) && '已回覆過這個（可以改選）'].filter(Boolean).join('\n') || null,
        on: { click: () => (free(o) && cur !== o ? write(o + '：') : pick(o)) } }, o, o === q.defOpt && [' ', withIcon('star', '預設', 'fill')], isAnsweredOpt(o, q.answerOpt) && [' ', withIcon('check', '已答', 'ok')]);
      // 已回覆的題收成一行，要按「改答案」才展開選項，避免誤點改掉
      const shown = q.answer || (q.settled && `照預設 ${q.defOpt || q.def.split(/[｜|]/)[0]}（已自動套用）`);
      if (shown && !unfold.has(`${key}|${i}`) && !got.has(i)) {
        return h('div.iq.done.folded', h('div.iq-t', h('span.iq-n', String(i + 1)),
          h('span.grow', { title: q.text }, q.text.length > 30 ? q.text.slice(0, 30) + '…' : q.text, h('span.dim', '　→ '), rich(shown)),
          h('button.chip', { title: '展開選項重新回答', on: { click: () => { unfold.add(`${key}|${i}`); draw(); } } }, '改答案')));
      }
      return h('div.iq', { class: got.has(i) || shown ? 'done' : '' },
        h('div.iq-t', h('span.iq-n', String(i + 1)), h('span.grow', rich(q.text)),
          shown && h('button.chip.iq-fold', { title: '收回成一行（這次選的會清掉）', on: { click: () => { unfold.delete(`${key}|${i}`); got.delete(i); draw(); } } }, '收合')),
        q.bad?.length > 0 && h('div.iq-bad', withIcon('triangle-alert', '格式不合：' + q.bad.join('、'), 'warn')),
        q.lines?.length > 0 && h('div.iq-l', q.lines.map((l) => h('div.iq-li', h('span.iq-lb', l.label), h('span.grow', subText(l.text))))),
        q.def && h('div.iq-m', '預設：', rich(q.def)),
        q.answer && h('div.iq-m', '已回覆：', rich(q.answer)),
        h('div.iq-o', q.options.map(chip),
          h('button.chip', { class: other ? 'on' : '', title: '不在上面選項裡：自己寫答案', on: { click: () => write('') } },
            withIcon('pencil', other ? (cur.length > 16 ? cur.slice(0, 16) + '…' : cur) : '自己寫答案'))));
    }), h('div.btns', send));
  };
  draw();
  return box;
}

// 需求 → Spec 的 ticket：AC 已 commit 數／總數（伺服器從 spec 追溯表與 git log 推算）
function acChip(it) {
  if (!it.spec || !it.ac) return null;
  if (it.ac.missing) return h('span.iac.warn', { title: `找不到 spec 檔：${it.spec}` }, withIcon('triangle-alert', 'spec'));
  if (!it.ac.total) return null;
  const all = it.ac.done >= it.ac.total;
  return h('span.iac', { class: all ? 'all' : '', title: `spec：${it.spec}\n已有 commit 的 AC：${it.ac.doneIds.join('、') || '（還沒有）'}\n（commit 訊息帶 [${it.id} ACx.y] 才算）` }, `AC ${it.ac.done}/${it.ac.total}`);
}

// 展開看每條 AC 在驗什麼（●＝已有帶標記的 commit，不代表已驗證）
function acList(it) {
  const xs = it.ac?.items;
  if (!xs?.length) return null;
  return h('details.iaclist', h('summary', `驗收條件：已 commit ${it.ac.done}/${it.ac.total}（點開看每條在驗什麼；有 commit 不等於驗證過）`),
    xs.map((a) => h('div.iacit', { class: a.done ? 'done' : '' }, h('b', `${a.done ? '● 已 commit' : '○ 未 commit'}　${a.id}`), a.kind && h('span.dim', `（${a.kind}）`), ' ', a.text)));
}

const convIssueIds = (c) =>new Set(c?.handoff?.issueIds || []);
function mentions(id, after) {
  const cs = S.convs.filter((c) => c.state === 'recent' && c.handoff?.issueIds?.includes(id)).slice(0, 3);
  return cs.length ? h('div.isrc', '相關對話：', cs.map((c) => h('a', { title: c.projectCwd || '', on: { click: () => { after?.(); openConversation(c); } } }, c.title))) : null;
}
// mine：這條是目前對話動過的（新增或改過狀態）→ 標「本對話」
function issueRow(dir, it, { compact = false, after = null, mine = false } = {}) {
  const closed = !OPEN.has(it.status);
  const tip = [it.title, it.next && '下一步：' + it.next, it.doneWhen && '完成：' + it.doneWhen, it.blockedBy && '等待：' + it.blockedBy, it.result && '結論：' + it.result, it.asks?.length && '待確認：\n' + it.asks.map((q, i) => `${i + 1}. ${q.text}${q.options.length ? `（${q.options.join('／')}）` : ''}`).join('\n')].filter(Boolean).join('\n');
  return h('div.issue', { class: [PRIO_CLS[it.priority] || '', 's-' + it.status, compact ? 'compact' : '', mine ? 'mine' : ''].join(' '), title: compact ? tip : null },
    h('div.irow', statusSym(it, (e) => statusMenu(e, dir, it)), h('span.iid', it.id), mine && h('span.imine', { title: '目前這個對話新增或處理過的項目' }, '本對話'), ownerChip(it), !compact && kindChip(it),
      h('span.ititle', rich(it.title || '（無標題）')),
      acChip(it),
      compact && !closed && pending(it) ? h('button.iaskn', { title: '有要你回覆的待確認：點開逐題選答案', on: { click: (e) => { e.stopPropagation(); openIssues(dir); } } }, withIcon('circle-help', String(pending(it)))) : null,
      !closed && h('button.ihand', { title: '交給 Claude 處理（注入到這個目錄的對話）', on: { click: (e) => { e.stopPropagation(); handToClaude(dir, it).then((ok) => ok && after?.()); } }, 'aria-label': '交給 Claude' }, compact ? icon('play') : withIcon('play', '交給 Claude'))),
    !compact && h('div.isub',
      it.next && h('div', h('span.k', '下一步'), rich(it.next)),
      it.doneWhen && h('div.when', '完成：', rich(it.doneWhen)),
      it.blockedBy && h('div', h('span.k', '等待'), it.blockedBy),
      it.spec && h('div', h('span.k', 'spec'), it.spec),
      acList(it),
      it.result && h('div', h('span.k', '結論'), rich(it.result)),
      !closed && it.asks?.length ? askPanel(dir, it, after) : null,
      it.note && h('div.dim', it.note),
      mentions(it.id, after)));
}

// 接續卡片只放目前狀態＋一個下一步；待辦不在這裡重複，統一看下方待辦清單
export function renderHandoff(ho, conv, fallbackText) {
  const st = ho.step;
  const reply = (text) => inject(text, { tab: tabOf(conv?.id) || activeTab() });
  let next = null, btns = [];
  if (st && ho.structured) {
    next = h('div.ho-next', ownerChip(st), rich(st.text), st.doneWhen && h('div.when', '完成：', rich(st.doneWhen)));
    if (st.options.length) btns = st.options.map((o) => h('button', { title: `回覆：${o}`, on: { click: async () => { const v = await editBeforeSend(o, '回覆 Claude'); if (v) reply(v); } } }, optLabel(o)));
    else if (st.owner === 'me') btns = [st.ask ? h('button', { title: '輸入回覆（預填問題，可改寫後送出）', on: { click: async () => { const v = await ask({ title: '回覆 Claude', input: st.text, multiline: true, ok: keyHint('送出（Ctrl+Enter）') }); if (v && v.trim()) reply(v.trim()); } } }, withIcon('pencil', '回覆')) :h('button', { title: '告訴 Claude 這一步你已經做完', on: { click: () => reply(`已完成：${st.text}。請繼續。`) } }, withIcon('check', '我做完了'))];
    else btns = [h('button', { title: resumeText(conv) || fallbackText, on: { click: () => resumeHandoff(conv, fallbackText) } }, withIcon('play', '繼續'))];
  } else if (ho.next) {
    next = h('div.ho-next', ho.next);
    btns = [h('button', { title: fallbackText, on: { click: () => resumeHandoff(conv, fallbackText) } }, withIcon('play', '依接續繼續'))];
  }
  const wrote = fmtHoTime(ho.updatedAt);
  return h('div', h('h3', withIcon('pin', '接續')), h('div.card.ho',
    ho.topic && h('div.ho-sec', h('b.ho-lbl', '主題'), h('div.ho-topic', { title: ho.topic }, ho.topic)),
    ho.done && h('div.ho-sec', h('b.ho-lbl', '目前'), h('div.ho-state', rich(ho.done))),
    next && h('div.ho-sec', h('b.ho-lbl', '下一步'), next),
    (wrote || ho.missedAt) && h('div.ho-meta', wrote && h('span.ho-time', '接續寫入：' + wrote), ho.missedAt && h('span.ho-missed', '本輪未更新'))),
  btns.length ? h(st?.options.length && ho.structured ? 'div.btns.ho-opts' : 'div.btns', { style: { marginTop: '6px' } }, btns) : null);
}

// 目錄待辦的標題列與前 LIMITS.issues 條未完成（本對話的排前面）；renderDirIssues 與右欄任務頁共用（T-041 R3）
export function openIssueRows(d, conv = null) {
  const mine = convIssueIds(conv);
  const open = d.items.filter((it) => OPEN.has(it.status)).sort((a, b) => mine.has(b.id) - mine.has(a.id));
  const nMine = open.filter((it) => mine.has(it.id)).length;
  const head = h('h3', withIcon('clipboard-list', `待辦・${d.project}　`), badges(d.stats, { onClick: () => openIssues(d.dir) }), nMine ? h('span.imine', { style: { marginLeft: '6px' } }, `本對話 ${nMine}`) : null);
  const list = open.length ? h('div.ilist', open.slice(0, LIMITS.issues).map((it) => issueRow(d.dir, it, { compact: true, mine: mine.has(it.id) }))) : h('div.dim', { style: { fontSize: '12px' } }, `ISSUES.md 的 ${d.stats.total} 條都已結案`);
  return { head, list, open };
}

// more:false＝不放自己的「完整清單」鈕（任務頁的 taskActions 已有一顆）
export function renderDirIssues(d, conv = null, { more = true } = {}) {
  const { head, list, open } = openIssueRows(d, conv);
  return h('div', head, list,
    more && h('div.btns', { style: { marginTop: '6px' } }, h('button', { on: { click: () => openIssues(d.dir) } }, open.length > LIMITS.issues ? `全部 ${open.length} 條 →` : '完整清單 →')));
}

export function openIssues(dir) {
  let cur = dir ? dirKey(dir) : null;
  const mine = convIssueIds(currentConv());
  const F = { status: 'open', owner: 'all', kind: 'all', scope: 'all' };
  const nav = h('div.iss-nav'), body = h('div.iss-body');
  let off = null;
  const L = openLayer({ title: '待辦（各目錄的 ISSUES.md）', icon: 'clipboard-list', wide: true, onClose: () => off?.() });
  L.body.classList.add('flush'); L.body.append(h('div.iss', nav, body));
  off = bus.on('issues', draw);
  const chips = (key, opts) => h('div.ifil', opts.map(([v, t]) => h('button.chip', { class: F[key] === v ? 'on' : '', on: { click: () => { F[key] = v; draw(); } } }, t)));
  function draw() {
    const dirs = [...S.issues.values()].sort((a, b) => b.stats.open - a.stats.open || a.project.localeCompare(b.project));
    if (!cur || !S.issues.has(cur)) cur = dirs[0] ? dirKey(dirs[0].dir) : null;
    nav.replaceChildren(...(dirs.length ? dirs.map((d) => h('button', { class: dirKey(d.dir) === cur ? 'on' : '', title: d.dir, on: { click: () => { cur = dirKey(d.dir); draw(); } } },
      h('span.nm', d.project), badges(d.stats) || h('span.dim', '0'))) : [h('div.dim', { style: { padding: '8px' } }, '（沒有）')]));
    const d = cur && S.issues.get(cur);
    if (!d) { body.replaceChildren(h('div.dim', { style: { padding: '18px', lineHeight: 1.8 } }, '還沒有任何專案目錄有 ISSUES.md。', h('br'), 'Claude 在對話結尾的「接續」開出跨輪待辦時，會在工作目錄建立這份檔案；之後兩邊共用同一份。')); return; }
    const prevTop = body.querySelector('.iss-list')?.scrollTop || 0; // 清單整份重建，捲動位置要搬過去
    const items = d.items.filter((it) => (F.status === 'all' || (F.status === 'open') === OPEN.has(it.status))
      && (F.owner === 'all' || it.owner === F.owner) && (F.kind === 'all' || it.kind === F.kind) && (F.scope === 'all' || mine.has(it.id)))
      .sort((a, b) => mine.has(b.id) - mine.has(a.id));
    body.replaceChildren(
      h('div.iss-h', h('b', d.project), h('span.dim.grow', { title: d.file }, d.dir), h('span', `未完成 ${d.stats.open}／共 ${d.stats.total}`), badges(d.stats, { full: true }),
        plug.on('handoff.triage-btn', 'claude') && h('button', { title: '盤點這個目錄的對話、待辦與 git', on: { click: () => lazyCall('triage', 'openTriage', d.dir) } }, withIcon('scan-search', '盤點')),
        h('button', { on: { click: () => api.post('/api/issues/open', { dir: d.dir }).then((r) => !r.ok && toast(r.error, { err: true })) } }, withIcon('file-text', '開啟 ISSUES.md'))),
      h('div.iss-f', chips('status', [['open', '未完成'], ['closed', '已結案'], ['all', '全部']]),
        mine.size ? chips('scope', [['all', '所有對話'], ['mine', '本對話']]) : null,
        chips('owner', [['all', '全部負責'], ['me', '我'], ['claude', 'Claude'], ['ext', '外部']]),
        chips('kind', [['all', '全部類型'], ...KINDS.map((k) => [k, k])])),
      h('div.iss-list', items.length ? items.map((it) => issueRow(d.dir, it, { after: () => L.close(), mine: mine.has(it.id) })) : h('div.dim', { style: { padding: '12px' } }, '沒有符合的項目'),
        F.status === 'open' && d.stats.closed ? h('button.more-closed', { on: { click: () => { F.status = 'all'; draw(); } } }, `顯示已結案的 ${d.stats.closed} 條`) : null));
    const list = body.querySelector('.iss-list'); if (list) list.scrollTop = prevTop;
  }
  draw(); loadIssues();
}
