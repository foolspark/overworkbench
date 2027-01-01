// codeql.js — 修正清單面板（CC-149 先行版；延後載入：Ctrl+K「修正清單」與側欄專案右鍵經 lazy.js 的 lazyCall('codeql', 'openCodeql', dir) 打開）
// 版面：頂列（上次抓取時間、重新整理、Deep Scan key 狀態）→ 修正紀錄（修正中／做完的，可放棄、清理 worktree）→ 清單（每張審核中的 PR 一組、累積一組，
// 每列勾選框、嚴重度、來源、標題、位置、狀態）→ 底列（自動挑前 N 筆、開始修正）。開始修正＝依目標分支拆組，每組開一個對話分頁。
// 資料：GET /api/codeql/inbox?dir=；伺服器背景抓完廣播 ws:codeql。
import { h, toast, withIcon } from '../util.js';
import { api, bus } from '../api.js';
import { openLayer, confirmBox } from './layer.js';
import { startConversation } from '../tabs.js';
import { groupView, levelOf, SRC_LABEL, STATUS_LABEL, pickable, autoPick, codeqlPrompt } from '../codeql-map.js';

const fmtAt = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString('zh-TW', { hour12: false }); };
const projectOf = (dir) => String(dir || '').split(/[\\/]/).filter(Boolean).pop() || dir;
const link = (url, text) => (url && /^https:\/\//.test(url) ? h('a', { href: url, target: '_blank', rel: 'noopener' }, text) : text);
const RUN_STATUS = { open: '修正中', done: '已開 PR', abandoned: '已放棄' };

export function openCodeql(dir) {
  const st = { data: null, loading: true, busy: '', checked: new Set(), n: 15, keySaved: null, open: new Set() };
  let closed = false;
  const off = bus.on('ws:codeql', (m) => { if (!closed && String(m.dir || '').toLowerCase() === String(dir).toLowerCase()) reload(); });
  const L = openLayer({ title: `修正清單・${projectOf(dir)}`, icon: 'wrench', wide: true, cls: 'cq-box', onClose: () => { closed = true; off?.(); } });
  const q = '?dir=' + encodeURIComponent(dir);

  async function reload() {
    let r, k;
    // 網路中斷時 api 會丟例外：清掉「讀取中…」、顯示錯誤，按鈕回到可按（重新整理可重試）
    try { [r, k] = await Promise.all([api.get('/api/codeql/inbox' + q), api.get('/api/codeql/key')]); }
    catch (e) { if (closed) return; st.loading = false; st.error = `讀取清單失敗：${e.message || e}`; render(); return; }
    if (closed) return;
    st.loading = false; st.keySaved = !!k.saved;
    if (!r.ok) { st.data = null; st.error = r.error || '讀取清單失敗'; render(); return; }
    st.error = ''; st.data = r;
    const ok = new Set(r.items.filter(pickable).map((x) => x.key));
    for (const key of [...st.checked]) if (!ok.has(key)) st.checked.delete(key);
    render();
  }
  async function act(label, fn) {
    if (st.busy) return;
    st.busy = label; render();
    try { await fn(); } catch (e) { toast(`操作失敗：${e.message || e}`, { err: true, ms: 8000 }); } finally { st.busy = ''; if (!closed) await reload(); }
  }
  const refresh = () => act('正在從各來源抓取…', async () => {
    const r = await api.post('/api/codeql/collect', { dir });
    toast(r.ok ? '清單已更新' : r.error || '抓取失敗', { err: !r.ok, ms: r.ok ? 2600 : 8000 });
  });
  const startFix = () => act('正在建立工作目錄…', async () => {
    const keys = [...st.checked];
    if (!keys.length) return toast('沒有勾選項目');
    const r = await api.post('/api/codeql/start', { dir, keys });
    if (!r.ok) return toast(r.error || '開始修正失敗', { err: true, ms: 8000 });
    st.checked.clear();
    for (const run of r.runs) await startConversation({ cwd: run.cwd, prefill: codeqlPrompt(r.cli, run) });
    toast(`已開 ${r.runs.length} 個修正對話`);
  });
  const runOp = (op, run) => act(op === 'release' ? '正在放棄…' : '正在清理…', async () => {
    if (op === 'release' && !(await confirmBox(`放棄這次修正？${run.count} 筆項目會回到待修（工作目錄留著，之後可清理）。對話分頁請自己關。`, { ok: '放棄' }))) return;
    const r = await api.post('/api/codeql/' + op, { dir, run: run.id });
    if (!r.ok) toast(r.error || '失敗', { err: true, ms: 8000 });
  });

  function runsView(runs) {
    const shown = runs.filter((r) => !r.cleaned);
    if (!shown.length) return null;
    return h('div.cq-runs', h('h4', '修正紀錄'), h('table.tri-tbl', h('tbody', shown.map((r) => h('tr',
      h('td', h('span.cq-st', { dataset: { st: r.status } }, RUN_STATUS[r.status] || r.status)),
      h('td', r.mode === 'pr' ? `PR ${r.pr}` : '累積', '・', `${r.count} 筆`, '・', r.branch),
      h('td', r.prUrl ? link(r.prUrl, r.mode === 'pr' ? 'PR' : '開出的 PR') : h('span.dim', fmtAt(r.createdAt))),
      h('td.cq-act', r.status === 'open'
        ? h('button', { title: '項目回到待修', on: { click: () => runOp('release', r) } }, withIcon('x', '放棄'))
        : h('button', { title: '移除這次的 git worktree（有未 commit 的修改會拒絕）', on: { click: () => runOp('clean', r) } }, withIcon('trash-2', '清理'))))))));
  }

  function row(it, dupMap) {
    const lv = levelOf(it.rank), can = pickable(it);
    const dups = (it.dups || []).map((k) => dupMap.get(k)).filter(Boolean);
    const expanded = st.open.has(it.key);
    return [h('tr', { class: can ? '' : 'off' },
      h('td', h('input', { type: 'checkbox', checked: st.checked.has(it.key), disabled: !can || !!st.busy,
        on: { change: (e) => { if (e.target.checked) st.checked.add(it.key); else st.checked.delete(it.key); renderFoot(); } } })), // 不整個重畫：焦點留在這一格
      h('td', h('span.cq-lv', { dataset: { lv: lv.id } }, lv.label)),
      h('td', h('span.cq-src', SRC_LABEL[it.src] || it.src), dups.length ? h('span.cq-dup', { title: dups.map((d) => `${SRC_LABEL[d.src] || d.src} ${d.key}`).join('\n') }, `＋${dups.length}`) : null),
      h('td', h('div.cq-t', { title: '點一下看訊息', on: { click: () => { if (expanded) st.open.delete(it.key); else st.open.add(it.key); render(); } } }, link(it.url, it.key), ' ', it.src === 'coderabbit' ? it.message.split('\n').find((l) => l.trim()) || it.title : it.title),
        h('div.dim', `${it.rule}・${it.path}${it.line ? `:${it.line}` : ''}`), it.note && h('div.tri-note', it.note)),
      h('td', h('span.cq-st', { dataset: { st: it.status } }, STATUS_LABEL[it.status] || it.status))),
    expanded && h('tr.cq-msg', h('td'), h('td', { colSpan: 4 }, h('pre', it.message || '（沒有訊息）')))];
  }

  const groupBoxes = []; // 每組的全選框與它可勾的項目：逐列勾選時同步
  function listView(items) {
    groupBoxes.length = 0;
    if (!items.length) return h('div.dim', st.data?.fetchedAt ? '清單是空的：沒有開著的告警或審查意見' : '還沒抓過，按「重新整理」');
    const dupMap = new Map(items.map((x) => [x.key, x]));
    return groupView(items).map((g) => {
      const can = g.items.filter(pickable);
      const all = can.length && can.every((x) => st.checked.has(x.key));
      const box = h('input', { type: 'checkbox', checked: !!all, disabled: !can.length || !!st.busy,
        on: { change: (e) => { for (const x of can) { if (e.target.checked) st.checked.add(x.key); else st.checked.delete(x.key); } render(); } } });
      groupBoxes.push({ box, can });
      return h('div.cq-grp',
        h('h4', h('label', box, ' ', link(g.url, g.title)),
          h('span.dim', `・${g.items.length} 筆，可修 ${can.length}`)),
        h('table.tri-tbl', h('tbody', g.items.flatMap((it) => row(it, dupMap)))));
    });
  }

  const foot = { n: null, start: null, clear: null };
  // 跟著勾選變的控制項：開始按鈕的筆數、清除勾選、各組全選框
  function renderFoot() {
    if (foot.start) foot.start.replaceChildren(withIcon('play', `開始修正（${st.checked.size} 筆）`));
    if (foot.clear) foot.clear.disabled = !!st.busy || !st.checked.size;
    for (const { box, can } of groupBoxes) box.checked = can.length > 0 && can.every((x) => st.checked.has(x.key));
  }
  function render() {
    const d = st.data;
    const head = h('div.cq-head',
      h('span.dim', st.busy || (d?.fetchedAt ? `上次抓取：${fmtAt(d.fetchedAt)}` : '還沒抓過')),
      h('span.dim', st.keySaved ? 'Deep Scan：已設定 key' : 'Deep Scan：沒設 key（Ctrl+K「設定 CodeRabbit API key」）'),
      h('button', { disabled: !!st.busy, on: { click: refresh } }, withIcon('refresh-cw', '重新整理')));
    const notes = (d?.notes || []).filter((n) => !/略過 Deep Scan/.test(n) || st.keySaved);
    // replaceChildren 會把 null 變成「null」文字，空的一律濾掉
    L.body.replaceChildren(...[head,
      st.loading ? h('div.dim', '讀取中…') : st.error ? h('div.tri-note', st.error) : null,
      notes.length ? h('div.tri-note', notes.join('\n')) : null,
      d && runsView(d.runs || []),
      d && h('div.cq-list', listView(d.items || []))].filter(Boolean));
    foot.n = h('input.cq-n', { type: 'number', min: 1, max: 50, step: 1, value: st.n, on: { change: (e) => { st.n = Math.max(1, Math.min(50, Math.floor(Number(e.target.value)) || 15)); e.target.value = st.n; } } });
    foot.start = h('button.primary', { disabled: !!st.busy, on: { click: startFix } });
    foot.clear = h('button', { on: { click: () => { st.checked.clear(); render(); } } }, '清除勾選');
    renderFoot();
    L.setFoot(
      h('span.dim', '自動挑前'), foot.n, h('span.dim', '筆'),
      h('button', { disabled: !!st.busy || !d, title: '兩段式：每張審核中的 PR 先各取最嚴重的 5 筆，剩下名額照優先級補（PR ＞ 累積、嚴重 ＞ 建議）；每個對話最多 10 筆；之前沒修好的不自動挑', on: { click: () => { st.checked = new Set(autoPick(d.items, st.n)); render(); } } }, withIcon('wand-sparkles', '自動挑選')),
      foot.clear,
      foot.start);
  }
  render();
  reload();
  return { L, st, reload };
}
