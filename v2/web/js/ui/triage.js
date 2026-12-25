// triage.js — T-031 工作台盤點面板（延後載入：待辦標題列「盤點」與側欄專案右鍵「盤點」經 lazy.js 的 lazyCall('triage', 'openTriage', dir) 打開）
// 版面由上到下：時間戳＋重新盤點、對話表、建議順序與驗收方案（表格：順序／編號／項目／目前狀態／下一步／擋住關係／交給 Claude，每列下接驗收步驟與通過條件）、不一致清單、與上次比較（compare 為 null 不顯示）。
// 資料：GET /api/issues/triage?dir= → {file, result, compare, job}；沒結果就 POST 開第一輪；AI pending 時訂閱 ws:job，另每 3 秒輪詢直到不是 pending。
import { h, toast, withIcon } from '../util.js';
import { api, bus } from '../api.js';
import { openLayer, ask, confirmBox } from './layer.js';
import { S, loadConvs } from '../store.js';
import { sendToDir } from './issues.js';
import { deleteHint } from './sidebar.js';
import { rowsOf, NO_PREV_ORDER_TEXT, runArchiveBatch, fixPrompt, orderRows, orderCells, accOf, blockOf, handPrompt } from '../triage-map.js';

const VERB = { archive: '歸檔', delete: '刪除' }; // 批次動作：同一個流程，刪除走 /delete（送進系統回收區）

const fmtAt = (iso) => { const d = new Date(iso); return isNaN(d) ? String(iso || '') : d.toLocaleString('zh-TW', { hour12: false }); };
const projectOf = (dir) => String(dir || '').split(/[\\/]/).filter(Boolean).pop() || dir;

/** 打開盤點面板；回傳 { L, st, render, reload }（S10 的批次歸檔／交給 Claude 修正接在這裡） */
export function openTriage(dir) {
  // st：面板狀態。checked＝使用者勾選的對話 id（換一份結果時依 defaultChecked 重設）
  const st = { dir, file: null, result: null, compare: null, job: null, loading: true, error: '', checked: new Set(), seenFile: null, gone: new Set() };
  let timer = null, closed = false;
  const offJob = bus.on('ws:job', ({ job }) => { if (st.job && job?.id === st.job.id && job.status !== 'running') reload(); });
  const L = openLayer({ title: `盤點・${projectOf(dir)}`, icon: 'scan-search', wide: true, cls: 'tri-box',
    onClose: () => { closed = true; clearTimeout(timer); offJob?.(); } });
  const pending = () => !!st.job || st.result?.ai?.status === 'pending';

  function schedule() { clearTimeout(timer); if (!closed && pending()) timer = setTimeout(reload, 3000); }

  async function reload() {
    if (closed) return;
    const r = await api.get('/api/issues/triage?dir=' + encodeURIComponent(dir));
    if (closed) return;
    st.loading = false;
    if (!r.ok) { st.error = r.error || '讀取盤點結果失敗'; render(); return; }
    st.error = '';
    st.file = r.file; st.result = r.result; st.compare = r.compare; st.job = r.job;
    if (st.file !== st.seenFile) { st.seenFile = st.file; st.gone = new Set(); st.checked = new Set(rowsOf(st.result?.classified, []).filter((x) => x.defaultChecked).map((x) => x.id)); }
    render(); schedule();
    return r;
  }

  async function start(call) {
    st.loading = true; render();
    const r = await call();
    if (!r.ok) { st.loading = false; toast(r.error || (r.unsupported ? '目前的 agent 不支援背景盤點' : '盤點失敗'), { err: true }); render(); return; }
    st.job = { id: r.jobId, file: r.file };
    await reload();
  }
  const rerun = () => start(() => api.post('/api/issues/triage', { dir }));
  const retry = () => start(() => api.post('/api/issues/triage/retry', { dir, file: st.file }));

  function convTable(res) {
    const { ai = {} } = res; // 不寫成 res 點 ai：公開閘門會把它當網址
    const rows = rowsOf(res.classified, ai.status === 'ok' ? ai.verdicts || [] : [], st.gone);
    const vids = new Set(ai.status === 'ok' ? (ai.verdicts || []).filter((v) => v.category === '可關').map((v) => v.id) : []);
    const conv = new Map(((res.snapshot && res.snapshot.conversations) || []).map((c) => [c.id, c]));
    if (!rows.length) return h('div.dim', '這個目錄沒有最近的對話');
    return h('table.tri-tbl', h('thead', h('tr', h('th', ''), h('th', '分類'), h('th', '對話'), h('th', '理由'))),
      h('tbody', rows.map((r) => h('tr', { class: r.checkable ? '' : 'off' },
        h('td', h('input', { type: 'checkbox', checked: st.checked.has(r.id), disabled: !r.checkable, title: r.checkable ? '' : r.note,
          on: { change: (e) => { if (e.target.checked) st.checked.add(r.id); else st.checked.delete(r.id); } } })),
        h('td', h('span.tri-cat', { dataset: { cat: r.category } }, r.category)),
        h('td', h('div.tri-ct', conv.get(r.id)?.title || r.id), r.stateTag && h('span.tri-tag', { dataset: { tag: r.stateTag } }, r.stateTag)),
        h('td', r.reason, r.category === '不確定' && vids.has(r.id) && h('span.tri-ai', 'AI 判定'), r.note && h('div.tri-note', r.note))))));
  }

  // 開著分頁的合成一個確認框：每筆標 idle／busy／waiting 並附勾選框；busy 醒目提示。回傳勾選的 id（取消＝空）
  async function confirmOpen(open, op = 'archive') {
    const verb = VERB[op];
    const picked = new Set(open.filter((o) => o.stateTag !== 'busy').map((o) => o.id)); // busy 預設不勾，要使用者明確選
    const hasBusy = open.some((o) => o.stateTag === 'busy');
    const extra = h('div.tri-confirm',
      h('div.dim', `以下 ${open.length} 筆對話正開在分頁中。勾選的會先關閉分頁再${verb}，沒勾的跳過。`),
      hasBusy && h('div.tri-busy', withIcon('triangle-alert', '標示 busy 的對話確認後會停掉仍在跑的 claude，進行中的工作會中斷。')),
      h('ul', open.map((o) => h('li', h('label', h('input', { type: 'checkbox', checked: picked.has(o.id),
        on: { change: (e) => { if (e.target.checked) picked.add(o.id); else picked.delete(o.id); } } }),
      h('span.tri-ct', titleOf(o.id, o.title)), o.stateTag && h('span.tri-tag', { dataset: { tag: o.stateTag } }, o.stateTag))))));
    const v = await ask({ title: `${verb}開著分頁的對話`, icon: op === 'delete' ? 'trash-2' : 'archive', ok: `關閉並${verb}勾選的`, danger: op === 'delete', extra });
    return v ? [...picked] : [];
  }
  const titleOf = (id, fallback) => fallback || ((st.result?.snapshot?.conversations || []).find((c) => c.id === id)?.title) || id;

  async function runChecked(op) {
    const res = st.result; if (!res || st.archiving) return;
    const verb = VERB[op];
    const { ai = {} } = res;
    const rows = rowsOf(res.classified, ai.status === 'ok' ? ai.verdicts || [] : [], st.gone)
      .filter((r) => r.checkable && st.checked.has(r.id)).map((r) => ({ id: r.id, title: titleOf(r.id), stateTag: r.stateTag }));
    if (!rows.length) return toast(`沒有勾選可${verb}的對話`);
    if (op === 'delete' && S.settings.confirmDelete && !(await confirmBox(`刪除勾選的 ${rows.length} 筆對話？\n${deleteHint(S.platform)}\n（只是暫時不用、以後可能想看，請改用「歸檔」）`, { ok: '刪除', danger: true }))) return;
    st.archiving = true; render();
    try {
      const out = await runArchiveBatch(rows, {
        post: (id, o) => api.post(`/api/conversations/${id}/${op}`, o),
        confirmOpen: (open) => confirmOpen(open, op), failMsg: `${verb}失敗`,
        reload: async () => { await loadConvs(true); await reload(); },
      });
      for (const id of out.ok) { st.checked.delete(id); st.gone.add(id); }
      st.batch = { ...out, verb, titles: Object.fromEntries(rows.map((r) => [r.id, r.title])) };
    } finally { st.archiving = false; render(); }
  }

  function batchResult() {
    const b = st.batch; if (!b) return null;
    const t = (id) => b.titles[id] || id;
    return h('div.tri-batch', h('div', `${b.verb}結果：成功 ${b.ok.length}、跳過 ${b.skipped.length}、失敗 ${b.failed.length}`),
      b.ok.length > 0 && h('div.dim', `成功：${b.ok.map(t).join('、')}`),
      b.skipped.length > 0 && h('div.dim', `跳過（分頁開著、沒勾選）：${b.skipped.map(t).join('、')}`),
      b.failed.length > 0 && h('div.tri-err', `失敗：${b.failed.map((f) => `${t(f.id)}（${f.error}）`).join('、')}`));
  }

  // AI 兩區（建議順序與驗收方案、不一致）共用的狀態：等待中／錯誤＋重試／內容
  function aiPart(res, fill) {
    const { ai = {} } = res; // 不寫成 res 點 ai：公開閘門會把它當網址
    if (ai.status === 'ok') return fill(ai);
    if (ai.status === 'failed') return h('div.tri-err', withIcon('triangle-alert', `AI 失敗：${ai.error || '未知錯誤'}`), h('button', { on: { click: retry } }, withIcon('rotate-ccw', '重試 AI')));
    return h('div.dim.tri-wait', withIcon('loader-circle', 'AI 分析中，等待中…', 'spin'));
  }

  function render() {
    const res = st.result;
    if (!res) { L.body.replaceChildren(st.error ? h('div.tri-err', st.error) : h('div.dim.tri-wait', withIcon('loader-circle', st.loading ? '盤點中…' : '還沒有盤點結果', 'spin'))); return; }
    const c = st.compare;
    L.body.replaceChildren(
      h('div.tri-head', h('span.tri-at', withIcon('clipboard-list', `結果時間 ${fmtAt(res.at)}`)), h('span.dim.grow', res.trimmed > 0 ? `快照超過上限，已裁掉 ${res.trimmed} 字` : ''),
        h('button', { disabled: pending() || st.loading, on: { click: rerun } }, withIcon('refresh-cw', '重新盤點'))),
      h('div.tri-convs', h('h4', '對話'), convTable(res),
        h('div.tri-act', h('button.archiveBtn', { disabled: st.archiving || pending(), on: { click: () => runChecked('archive') } }, withIcon('archive', '歸檔勾選的對話')),
          h('button.deleteBtn.danger', { disabled: st.archiving || pending(), on: { click: () => runChecked('delete') } }, withIcon('trash-2', '刪除勾選的對話'))), batchResult()),
      h('div.tri-order', h('h4', '建議順序與驗收方案'), aiPart(res, (ai) => (ai.order || []).length
        ? h('table.tri-tbl', h('thead', h('tr', ['順序', '編號', '項目', '目前狀態', '下一步', '擋住關係', ''].map((t) => h('th', t)))),
          h('tbody', orderRows(ai.order).flatMap((row) => orderTr(row, ai.order, res.snapshot?.issues?.open || []))))
        : h('div.dim', '沒有建議'))),
      h('div.tri-mis', h('h4', '不一致'), aiPart(res, (ai) => (ai.mismatches || []).length
        ? h('ul', ai.mismatches.map((m) => { const fix = fixPrompt(m); return h('li', h('b', m.issueId), ' ', m.desc, h('div.dim', `證據：${m.evidence}`),
          fix && h('button', { on: { click: () => sendToDir(dir, { id: m.issueId }, fix, `交給 Claude 修正：${m.issueId}`) } }, withIcon('play', '交給 Claude 修正'))); }))
        : h('div.dim', '沒有發現不一致'))),
      st.compare && h('div.tri-cmp', h('h4', '與上次比較'),
        h('div', c.top?.none ? NO_PREV_ORDER_TEXT : `上次建議的第一項 ${(c.top?.issueIds || []).join('、')}：${c.top?.state || ''}`),
        h('div.dim', c.stillOpen?.length ? `上次判可關、還沒歸檔：${c.stillOpen.map((id) => conv2title(res, id)).join('、')}` : '上次判可關的都已處理')));
  }
  // 建議順序一列＋驗收方案子列（舊結果沒有 acceptance 就不出子列）；被擋住或等外部時「交給 Claude」不能按
  function orderTr(row, order, open) {
    const c = orderCells(row), b = blockOf(row, order, open), fix = handPrompt(row.item), acc = accOf(row.item);
    const ids = (row.item.issueIds || []).join('、') || '—';
    const btn = fix && h('button.tri-hand', { disabled: b.blocked, title: b.blocked ? b.why : '交給 Claude 處理（注入到這個目錄的對話）',
      on: { click: () => sendToDir(dir, { id: row.item.issueIds[0] }, fix, `交給 Claude：${ids}`) } }, withIcon('play', '交給 Claude'));
    const main = h('tr', [c.no, ids, c.title, c.state, c.next, c.blocks].map((x) => h('td', x)), h('td', btn || ''));
    if (!acc) return [main];
    return [main, h('tr.tri-acc', h('td'), h('td', { colSpan: 6 },
      h('div.tri-acc-h', withIcon('circle-check', '驗收')),
      acc.steps.length > 0 && h('ol', acc.steps.map((s) => h('li', s))),
      acc.pass && h('div.tri-pass', `通過：${acc.pass}`)))];
  }
  const conv2title = (res, id) => ((res.snapshot?.conversations || []).find((x) => x.id === id)?.title || id);

  render();
  // 先顯示最新一份；沒有就開第一輪；有 running job 由 reload 接上（POST 也會接上同一筆）
  reload().then((r) => { if (r && r.ok && !r.file && !r.job) rerun(); });
  return { L, st, render, reload };
}

