// statuscard.js — 右欄狀態頁的合併狀態卡（T-041 R6、D11）：上下文、快取倒數（推估，只對 claude）、額度摘要。
// 額度詳細仍是 quota.js 的同一個節點（放在這張卡下面）；這裡只讀 lastQuota(agent) 已存的最後一筆，不發請求。
// 卡片是同一個 DOM 節點：右欄重畫時整塊搬過去；快取走秒（syncTick）只重畫卡片內容，不整欄重畫。
import { h, icon } from '../util.js';
import { statusSummary } from '../status-map.js';
import { cacheState } from '../cachettl-map.js';
import { lastQuota } from './quota.js';

// 列圖示一律 Lucide（status-map 的 emoji 只是資料，不畫出來；T-041 GAP：沿用既有圖示，不新增）
const ICONS = { ctx: 'brain', cache: 'zap', quota: 'gauge' };
const TICK_MS = 30000;

const card = h('div.statuscard');
let input = null, timer = null;

function draw() {
  if (!input) { card.replaceChildren(); return false; }
  const s = statusSummary({ agent: input.agent, usage: input.usage, cache: cacheState(input.conv), quota: lastQuota(input.agent) });
  card.replaceChildren(...s.rows.map((r) => h('div.kv.srow', { dataset: { row: r.key } }, icon(ICONS[r.key] || 'info'), h('span', r.text))));
  return s.rows.length > 0;
}

// input：{ agent, usage, conv }（usage 同 updateUsageChip 收到的物件、conv 是清單記錄）；沒有任何列回 null（不畫空卡）
export function statusCard(next) {
  input = next && typeof next === 'object' ? next : null;
  return draw() ? card : null;
}

// 唯一的 30 秒走秒：右欄看得到（含頁面在前景）、停在狀態頁、作用中 agent 是 claude 才跑，其他狀態清掉。可重複呼叫（冪等）
export function syncTick({ visible, tab, agent } = {}) {
  const on = !!visible && tab === 'status' && agent === 'claude';
  if (on && !timer) { timer = setInterval(draw, TICK_MS); draw(); }
  else if (!on && timer) { clearInterval(timer); timer = null; }
}
