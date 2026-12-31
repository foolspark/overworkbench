// tasktab.js — 右欄任務頁的精簡區塊（T-041 R3／R4）：盤點建議前幾列、進行中 spec、三顆按鈕（完整清單／盤點／詳細接續）。
// 接續卡與目錄待辦仍由 issues.js 畫、inspector.js put；工作區照 home-map 的 pickWorkspace（R2 的選法）。
// 資料一律經 worktasks：triageBlock／specsBlock 開頭先呼叫冪等的 ensure(dir)，內容只從 peek(dir) 讀；這裡不發請求，盤點由 openTriage 自己發。
import { h, withIcon, ago } from '../util.js';
import { S, plug } from '../store.js';
import { activeTab } from '../tabs.js';
import { lazyCall } from '../lazy.js';
import { emptyRecent } from '../sidebar-map.js';
import { pickWorkspace, activeSpecs, sectionState, triageState, LIMITS } from '../home-map.js';
import { ensure, peek, invalidate, getSelected } from './worktasks.js';
import { openIssues } from './issues.js';
import { fullNewMenuItem } from './handoff-full.js';

const dirName = (d) => String(d || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(d || '');
const atText = (at) => { const ms = Date.parse(at); return Number.isFinite(ms) ? ago(ms) : String(at || ''); };
const SPEC_STATE = { running: '進行中', waiting: '等你回覆', done: '開發中' };
const row = (...kids) => h('div.tt-row', ...kids);

/** 任務頁的工作區：選中目錄 → activeCwd（作用中對話的目錄）→ 最近一筆接著上次 → 第一筆對話；都沒有回 null */
export function taskWorkspace(activeCwd) {
  const convs = S.convs || [];
  return pickWorkspace({ selected: getSelected(), activeCwd, recent: emptyRecent(convs, ago), convs });
}

/** 盤點建議前 LIMITS.triage 列；載入中、讀取失敗或閘控關閉回 null */
export function triageBlock(dir) {
  if (!dir) return null;
  ensure(dir);
  const t = peek(dir).triage;
  const st = triageState(t);
  const head = (extra = '') => h('h3', withIcon('scan-search', `盤點建議・${dirName(dir)}${extra}`));
  if (st === 'none') return h('div.tt-sec.tt-triage', head(), h('div.dim', '尚未盤點，按下方「盤點」開始'));
  if (st === 'pending') return h('div.tt-sec.tt-triage', head(), h('div.dim', '分析中…'));
  if (st !== 'ready') return null;
  return h('div.tt-sec.tt-triage', head(`・${atText(t.at)}`),
    t.items.slice(0, LIMITS.triage).map((it, i) => row(h('span.no', `${i + 1}.`), h('span.t', String(it?.title || it?.id || '')), it?.next ? h('span.dim.nx', String(it.next)) : null)));
}

/** 這個目錄進行中的 spec，最多 LIMITS.spec 筆；沒有、載入中或失敗回 null */
export function specsBlock(dir) {
  if (!dir) return null;
  ensure(dir);
  const sp = peek(dir).specs;
  if (sectionState(sp) !== 'ready') return null;
  const runs = activeSpecs(sp.items, dir);
  if (!runs.length) return null;
  return h('div.tt-sec.tt-specs', h('h3', withIcon('compass', `進行中的 spec・${dirName(dir)}`)),
    runs.map((r) => row(h('span.t', String(r.title || r.ticketId || r.id || '')), h('span.dim.nx', SPEC_STATE[r.status] || String(r.status || '')))));
}

/** 『完整清單』開待辦圖層、『盤點』開盤點圖層並讓快取失效、『詳細接續』走原本的「用詳細接續開新對話」；一顆都沒有回 null */
export function taskActions(dir) {
  const t = activeTab();
  const c = t && t.sessionId ? S.byId.get(t.sessionId) || null : null;
  const fullNew = fullNewMenuItem(c);
  const btns = [
    dir && plug.on('handoff.issues') && h('button', { on: { click: () => openIssues(dir) } }, withIcon('clipboard-list', '完整清單')),
    dir && plug.on('handoff.triage-btn') && h('button', { title: '盤點這個目錄的對話、待辦與 git', on: { click: () => { lazyCall('triage', 'openTriage', dir); invalidate(dir); } } }, withIcon('scan-search', '盤點')),
    fullNew && h('button', { title: fullNew.label, on: { click: fullNew.fn } }, withIcon('file-text', '詳細接續')),
  ].filter(Boolean);
  return btns.length ? h('div.btns.tt-actions', btns) : null;
}
