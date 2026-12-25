// knowledge.js — 知識庫：給 Claude 讀（tech-kb INDEX 回流）、也給人學（「教我這個」）
import { h, toast, matchAll, ago, icon, withIcon, keyHint } from '../util.js';
import { api } from '../api.js';
import { S as ST, bgOk, bgPick } from '../store.js';
import { openLayer, ask, confirmBox, closeAllLayers } from './layer.js';
import { inject, activeTab, startConversation } from '../tabs.js';

const KIND_ORDER = ['tech', 'note', 'memory', 'skill', 'legacy'];
// 補關鍵字用的模型＝執行那個 agent 的 fastModel（#116；'default'＝CLI 預設）
const fastModelOf = (id) => { const m = ST.settings?.agents?.[id || 'claude']?.fastModel || 'haiku'; return m === 'default' ? 'CLI 預設模型' : m; };
const KIND_LABEL = { tech: '技術筆記', note: '筆記', memory: '專案記憶', skill: 'Skills', legacy: '舊封存報告' };
const teachPrompt = (it) => `我想學習「${it.title}」。請先讀這份筆記：${it.file}\n然後當我的家教：先用 3 句話講核心概念，再問我 2 個問題確認我的程度，依我的回答逐步深入；每一段都附一個可動手的小練習。`;

export async function openKnowledge(kind = 'tech', focusFile = null) {
  const L = openLayer({ title: '知識庫', icon: 'library', wide: true, beforeClose: () => doc.guard() });
  const search = h('input', { type: 'search', placeholder: '搜尋標題、關鍵字、摘要…' });
  const chips = h('div.kinds');
  const items = h('div.kb-items');
  const banner = h('div');
  const right = h('div.kb-doc', h('div.db.dim', '選一篇來看。技術筆記會自動整理成 INDEX，日後的對話遇到相關主題時會自己查。'));
  const tools = h('div', { style: { display: 'flex', gap: '6px' } },
    h('button', { on: { click: newNote } }, withIcon('plus', '新筆記')),
    h('button', { title: '重建 tech-kb/INDEX.md', on: { click: async () => { const r = await api.post('/api/knowledge/reindex'); toast(r.ok ? `索引已更新（${r.count} 篇）` : r.error); } } }, withIcon('refresh-cw', '重建索引')));
  L.body.style.padding = '0';
  L.body.append(h('div.kb', h('div.kb-list', h('div.kb-tools', search, chips, tools), banner, items), right));
  const doc = docView(right, { onSaved: () => load() });
  let all = [], dups = [], selFile = focusFile;

  async function load() {
    const r = await api.get('/api/knowledge');
    if (!r.ok) { items.replaceChildren(h('div.dim', r.error)); return; }
    all = r.items; dups = r.dups; draw();
  }
  function draw() {
    const counts = {}; for (const it of all) counts[it.kind] = (counts[it.kind] || 0) + 1;
    chips.replaceChildren(...KIND_ORDER.filter((k) => counts[k]).map((k) => h('button.chip', { class: k === kind ? 'on' : '', on: { click: () => { kind = k; draw(); } } }, `${KIND_LABEL[k]} ${counts[k]}`)));
    const dupFiles = new Set(dups.flatMap((d) => [d.a, d.b]));
    const bare = kind === 'tech' ? all.filter((it) => it.kind === 'tech' && (!it.keywords.length || !it.summary)).length : 0;
    banner.replaceChildren(...[
      bare && h('div.kb-banner', { style: { borderColor: 'var(--accent)', color: 'var(--fg)' } },
        `${bare} 篇沒有關鍵字／摘要，日後的對話比較難自動找到它們。 `,
        bgOk('enrich') && h('button', { on: { click: async () => { const r = await api.post('/api/knowledge/enrich'); toast(r.ok ? `已在背景補齊（用 ${fastModelOf(bgPick('enrich')?.agent)}，右上可看進度／取消）` : r.error); } } }, withIcon('sparkles', '一鍵補齊'))),
      kind === 'tech' && dups.length && h('div.kb-banner', withIcon('triangle-alert', `有 ${dups.length} 組標題相近、疑似重複的筆記（標警告圖示）；可開啟比對後手動合併。`)),
    ].filter(Boolean));
    const q = search.value;
    const list = all.filter((it) => it.kind === kind && matchAll(`${it.title} ${it.keywords.join(' ')} ${it.summary} ${it.project || ''}`, q));
    items.replaceChildren(...list.map((it) => {
      const el = h('div.kb-it', { class: it.file === selFile ? 'sel' : '' },
        h('div.t', dupFiles.has(it.file) && [icon('triangle-alert', 'warn'), ' '], it.studied && [icon('check', 'ok'), ' '], it.title),
        h('div.s', it.summary || it.keywords.join('、') || (it.project ? it.project : ago(it.mtimeMs))));
      el.onclick = async () => { if ((await doc.guard()) === false) return; selFile = it.file; draw(); doc.show(it); };
      return el;
    }));
    if (!list.length) items.append(h('div.dim', { style: { padding: '14px' } }, q ? '沒有符合的項目' : '這個分類還沒有內容'));
  }
  async function newNote() {
    const title = await ask({ title: '新筆記', input: '', placeholder: '標題' });
    if (!title) return;
    const r = await api.post('/api/knowledge/new-note', { title });
    if (!r.ok) return toast(r.error, { err: true });
    kind = 'note'; selFile = r.path; await load();
    const it = all.find((x) => x.file === r.path); if (it) doc.show(it, { edit: true });
  }
  search.addEventListener('input', draw);
  await load();
  if (focusFile) { const it = all.find((x) => x.file === focusFile); if (it) { kind = it.kind; draw(); doc.show(it); } }
}

export function openDoc(it) { openKnowledge(it.kind, it.file); }

function docView(root, { onSaved }) {
  let cur = null, raw = '', editing = false, ta = null;
  const dirty = () => editing && ta && ta.value !== raw;
  async function show(it, { edit = false } = {}) {
    cur = it; editing = false;
    root.replaceChildren(h('div.db.dim', '載入中…'));
    const r = await api.get('/api/knowledge/file?path=' + encodeURIComponent(it.file));
    if (!r.ok) { root.replaceChildren(h('div.db.dim', r.error)); return; }
    raw = r.content; render(); if (edit) startEdit();
  }
  function header(extra) {
    const it = cur;
    return h('div.dh', h('div.dt', it.title),
      it.keywords.map((k) => h('span.tag', k)),
      h('span', { style: { flex: 1 } }),
      ...extra);
  }
  function render() {
    const it = cur;
    const body = h('div.db.md'); body.innerHTML = window.renderMarkdown ? window.renderMarkdown(raw) : '';
    root.replaceChildren(header([
      h('button.primary', { title: '開一個新對話，請 Claude 以這篇為教材教你', on: { click: teach } }, withIcon('graduation-cap', '教我這個')),
      h('button', { title: '把路徑送進目前的對話', on: { click: () => { if (!activeTab()) return toast('先開一個對話'); inject(`請參考這份筆記：${it.file}`, { submit: false }); toast('已填入目前對話'); } } }, withIcon('link', '引用')),
      h('button', { on: { click: startEdit } }, withIcon('pencil', '編輯')),
      h('button', { title: '在檔案總管中顯示', 'aria-label': '在檔案總管中顯示', on: { click: () => api.post('/api/knowledge/reveal', { path: it.file }).then((r) => !r.ok && toast(r.error, { err: true })) } }, icon('folder-open')),
    ]), body);
  }
  function startEdit() {
    editing = true; ta = h('textarea'); ta.value = raw;
    root.replaceChildren(header([
      h('span.dim', keyHint('Ctrl+S 儲存（存檔前自動備份）')),
      h('button', { on: { click: async () => { if (!dirty() || await confirmBox('放棄未儲存的修改？', { danger: true, ok: '放棄' })) { editing = false; render(); } } } }, '取消'),
      h('button.primary', { on: { click: save } }, withIcon('save', '儲存')),
    ]), h('div.db', { style: { padding: '0' } }, ta));
    ta.addEventListener('keydown', (e) => { if (e.key === 's' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } });
    ta.focus();
  }
  async function save() {
    const r = await api.post('/api/knowledge/save', { path: cur.file, content: ta.value });
    if (!r.ok) return toast('儲存失敗：' + r.error, { err: true });
    raw = ta.value; editing = false; render(); toast('已儲存'); onSaved?.();
  }
  async function teach() {
    await api.post('/api/knowledge/studied', { path: cur.file });
    closeAllLayers();
    startConversation({ cwd: 'home', prefill: teachPrompt(cur) });
  }
  return { show, guard: async () => (dirty() ? await confirmBox('有未儲存的修改，確定離開？', { danger: true, ok: '離開' }) : true) };
}
