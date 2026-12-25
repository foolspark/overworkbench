// agentbadge.js — agent 徽章（T-002 #82，spec R6／D6）：分頁、側欄對話列、資訊欄標題前的 Lucide 圖示，顏色是 agent 自己的。
// 要不要畫、畫哪個在純邏輯的 agents-map.js 的 badgeFor（資料來自 GET /api/agents 的 badge，前端不 import adapter）。
// 只啟用一個 agent、這一列也是那個 agent 時回 null（#92）：呼叫端的 h() 會略過 null，DOM 與沒有徽章時逐字相同。
// 顏色經 --agent-color 帶進 style.css 的 .abadge（不借 --tab-color，/color 色條照常並存）；h() 的 style 物件設不了自訂屬性，所以用 setProperty。
import { h, icon } from './util.js';
import { S } from './store.js';
import { badgeFor, badgeKey } from './agents-map.js';

// agent＝分頁的 tab.agent（termInfo）或對話記錄的 c.agent；沒給＝預設 agent
export function agentBadge(agent) {
  const b = badgeFor(S.agents, S.settings, agent);
  if (!b) return null;
  // title／aria-label 放在外層 span：<svg> 上的 title 屬性不會跳提示；圖示本身 aria-hidden
  const el = h('span.abadge', { title: b.label, role: 'img', 'aria-label': b.label }, icon(b.icon));
  el.style.setProperty('--agent-color', b.color);
  return el;
}

// 徽章的畫法（啟用的 agent 集合，#92）：app.js 只在這個值變了時補重畫分頁與資訊欄
export const badgesKey = () => badgeKey(S.agents, S.settings);
