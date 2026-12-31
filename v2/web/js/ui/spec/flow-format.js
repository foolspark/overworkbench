// ui/spec/flow-format.js — 需求流程（flow）子系統的純格式輔助：起始表單的今天日期、情況四象限、步驟計時。
// 只由 ui/spec.js 引用（T-040 R9）；不訂閱事件、不碰面板狀態。
const pad = (n) => String(n).padStart(2, '0');
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const quadrant = (s) => {
  if (!s) return '';
  const how = { '清楚/便宜': '直接改', '模糊/便宜': '原型先行', '清楚/貴': '先錄基準線、寫驗收測試再改', '模糊/貴': '切小段、每段都能回頭' }[`${s.clarity}/${s.costOfError}`];
  return `${s.clarity}、改錯${s.costOfError}${how ? ` → ${how}` : ''}`;
};
// base：重跑、修訂前累加的毫秒數（steps[x].spentMs），計時接著累加不歸零
export const dur = (a, b, base = 0) => { if (!a) return ''; const s = Math.max(0, Math.round(((b ? new Date(b) : new Date()) - new Date(a) + (Number(base) || 0)) / 1000)); return s >= 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${s} 秒`; };
