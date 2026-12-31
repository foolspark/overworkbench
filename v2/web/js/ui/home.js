// home.js — 工作區首頁（T-041 R1）：沒有分頁時 renderEmpty 在入口與恢復鈕下面 append 這裡回傳的 div.home。
// 四區依序：接著上次（emptyRecent 第 1 筆）、盤點建議順序（≤3）、進行中 spec（≤3）、最近對話（第 2～5 筆）；沒資料的區整塊不產生。
// 盤點與 spec 只取一個工作區（home-map 的 pickWorkspace），資料一律經 worktasks（只打 GET、可見才抓）；這裡不發請求、不開盤點面板。
import { h, withIcon, ago } from '../util.js';
import { S } from '../store.js';
import { emptyRecent } from '../sidebar-map.js';
import { pickWorkspace, splitRecent, activeSpecs, sectionState, triageState, LIMITS } from '../home-map.js';
import { openConversation, activeTab } from '../tabs.js';
import { track } from '../track.js';
import { ensure, peek, convsLoaded, getSelected } from './worktasks.js';
import { openTaskTab } from './inspector.js';

const dirName = (d) => String(d || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(d || '');
const atText = (at) => { const ms = Date.parse(at); return Number.isFinite(ms) ? ago(ms) : String(at || ''); };
const SPEC_STATE = { running: '進行中', waiting: '等你回覆', done: '開發中' };

const section = (name, title, ...kids) => h(`section.home-sec.${name}`, h('div.dim.home-h', title), ...kids);
const convItem = (r) => h('div.conv', { on: { click: () => { track('conv.resume'); openConversation(r.conv); } } }, h('div.t', r.title), h('div.m', `${r.project}・${r.time}・`, h('span.next', r.next)));

function triageSection(dir, t) {
  const st = triageState(t);
  const head = `盤點建議順序・${dirName(dir)}`;
  if (st === 'none') return section('home-triage', withIcon('clipboard-list', head), h('div.home-none', h('span.dim', '尚未盤點'), h('button', { on: { click: () => openTaskTab(dir) } }, '到任務頁盤點')));
  if (st === 'pending') return section('home-triage', withIcon('clipboard-list', head), h('div.dim', '分析中'));
  if (st !== 'ready') return null;
  return section('home-triage', withIcon('clipboard-list', `${head}・${atText(t.at)}`),
    ...t.items.slice(0, LIMITS.triage).map((it, i) => h('div.home-row', h('span.no', `${i + 1}.`), h('span.t', String(it?.title || it?.id || '')), it?.next ? h('span.dim.nx', String(it.next)) : null)));
}

function specSection(dir, sp) {
  if (sectionState(sp) !== 'ready') return null;
  const runs = activeSpecs(sp.items, dir);
  if (!runs.length) return null;
  return section('home-spec', withIcon('compass', `進行中的 spec・${dirName(dir)}`),
    ...runs.map((r) => h('div.home-row', h('span.t', String(r.title || r.ticketId || r.id || '')), h('span.dim.nx', SPEC_STATE[r.status] || String(r.status || '')))));
}

export function renderHome() {
  const box = h('div.home');
  const recent = emptyRecent(S.convs || [], ago);
  // boot 期間對話清單還沒載入：四區都當載入中，不畫、不出現任何空狀態文字
  if (sectionState({ loaded: convsLoaded(), items: recent }) === 'loading') return box;
  const { last, rest } = splitRecent(recent);
  if (last) box.append(section('home-last', withIcon('pin', '接著上次'), convItem(last)));
  const dir = pickWorkspace({ selected: getSelected(), activeCwd: activeTab()?.cwd, recent, convs: S.convs || [] });
  if (dir) {
    ensure(dir); // 冪等：已快取沒過期、或判準為假就不發 GET；資料到了由 app.js 的 bus 'worktasks' 重畫
    const p = peek(dir);
    const tri = triageSection(dir, p.triage); if (tri) box.append(tri);
    const sp = specSection(dir, p.specs); if (sp) box.append(sp);
  }
  if (rest.length) box.append(section('home-recent', '最近對話', ...rest.map(convItem)));
  return box;
}
