// 工作區首頁純邏輯（T-041 S1）：工作區選擇、最近對話拆分、進行中 spec 定義、區塊與盤點狀態、筆數上限。不依賴其他模組、不碰 DOM。
// 首頁和任務頁共用 isActiveSpec／activeSpecs 這套「進行中」定義。

/** 各區筆數上限 */
export const LIMITS = Object.freeze({ triage: 3, spec: 3, issues: 8 });

const str = (v) => (typeof v === 'string' ? v : '');
const nonEmpty = (v) => (typeof v === 'string' && v !== '' ? v : null);

// 路徑正規化（比照 store.js 的 dirKey 精神）：反斜線轉斜線、去結尾斜線、轉小寫
const norm = (p) => str(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** 首頁盤點與 spec 取的工作區：selected → activeCwd → recent[0] 的對話 cwd → convs[0].cwd；都沒有回 null */
export function pickWorkspace({ selected, activeCwd, recent, convs } = {}) {
  return nonEmpty(selected)
    || nonEmpty(activeCwd)
    || nonEmpty(Array.isArray(recent) ? recent[0]?.conv?.cwd : null)
    || nonEmpty(Array.isArray(convs) ? convs[0]?.cwd : null)
    || null;
}

/** emptyRecent 的輸出拆成「接著上次」與「最近對話」（第 2～5 筆） */
export function splitRecent(recent) {
  const a = Array.isArray(recent) ? recent : [];
  return { last: a.length ? a[0] : null, rest: a.slice(1, 5) };
}

/** 單筆 spec run 是否算進行中：running／waiting，或 done 且 issueStatus 為 doing／wait 且 dev 有值 */
export function isActiveSpec(run) {
  if (!run) return false;
  if (run.status === 'running' || run.status === 'waiting') return true;
  return run.status === 'done' && (run.issueStatus === 'doing' || run.issueStatus === 'wait') && typeof run.dev === 'string' && run.dev !== '';
}

/** 屬於 dir 的進行中 spec，順序同輸入，最多 LIMITS.spec 筆 */
export function activeSpecs(runs, dir) {
  if (!Array.isArray(runs)) return [];
  const d = norm(dir);
  if (!d) return [];
  return runs.filter((r) => isActiveSpec(r) && norm(r.project) === d).slice(0, LIMITS.spec);
}

/** 一般區塊狀態：loading／hidden／pending／empty／ready */
export function sectionState({ loaded, error, pending, items } = {}) {
  if (!loaded) return 'loading';
  if (error) return 'hidden';
  if (pending) return 'pending';
  if (Array.isArray(items) && items.length === 0) return 'empty';
  return 'ready';
}

/** 盤點區塊狀態：loading／hidden／pending／none（尚未盤點）／ready */
export function triageState({ loaded, error, pending, at, status, items } = {}) {
  if (!loaded) return 'loading';
  if (error) return 'hidden';
  if (pending) return 'pending';
  if (!at) return 'none';
  // 伺服器（features/handoff/lib/triage.js）存的成功狀態是 'ok'；'done' 是 spec 文字的寫法，兩個都算完成（T-041 GAP-5）
  if ((status !== 'done' && status !== 'ok') || !Array.isArray(items) || items.length === 0) return 'hidden';
  return 'ready';
}
