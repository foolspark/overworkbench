// T-041（R6、D11）：右欄狀態頁合併狀態卡與頂列 #usage 的純邏輯（不碰 DOM，只 import cachettl-map.js）。
// statusSummary({agent, usage, cache, quota}) → { chip, title, rows }
//   usage：updateUsageChip 收到的同一個物件；cache：cacheState 的回傳；quota：{agent, pct, at} 或 null。
//   chip 與 b813bea 的 updateUsageChip 寫進 #usage 的 textContent 逐字相同（'—'、'已壓縮'、'N%'）。
import { cacheLabel } from './cachettl-map.js';

const CLAUDE = 'claude';

export function statusSummary({ agent, usage, cache, quota } = {}) {
  const rows = [];
  const lines = [];
  let chip = '—';
  if (usage && usage.ok) {
    if (usage.tokens == null) chip = '已壓縮';
    else {
      const pct = Math.round((usage.tokens / usage.contextWindow) * 100);
      chip = `${pct}%`;
      if (Number.isFinite(pct)) {
        const text = `上下文 ${pct}%`;
        rows.push({ key: 'ctx', icon: '🧠', text }); // emoji-ok：AC6.1 規定的列圖示是文字內容，由 DOM 端決定怎麼畫
        lines.push(text);
      }
    }
  }
  if ((agent || CLAUDE) === CLAUDE && cache) {
    const label = cacheLabel(cache);
    if (label) {
      if (cache.kind === 'live') {
        const text = `快取剩 ${Math.ceil(cache.remainMs / 60000)} 分（推估）`;
        rows.push({ key: 'cache', icon: '⏳', text }); // emoji-ok：AC6.1 規定的列圖示是文字內容，由 DOM 端決定怎麼畫
        lines.push(text);
      } else rows.push({ key: 'cache', icon: '⏳', text: label.text }); // emoji-ok：AC6.1 規定的列圖示是文字內容，由 DOM 端決定怎麼畫
    }
  }
  if (quota && quota.agent === agent && Number.isFinite(quota.pct)) {
    const text = `額度 ${quota.pct}%`;
    rows.push({ key: 'quota', icon: '📊', text }); // emoji-ok：AC6.1 規定的列圖示是文字內容，由 DOM 端決定怎麼畫
    lines.push(text);
  }
  return { chip, title: lines.join('\n'), rows };
}
