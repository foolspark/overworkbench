// spec 面板的 token 成本顯示（T-039 R4）：純函式、不碰 DOM；回傳純文字，放進 HTML 時照舊經 esc()。
// 數字一律用 cost-view.js 的 fmtTokens；specCostText／tokenText 不動，這裡只放新的清單、切片表與狀態文字。
import { fmtTokens } from './cost-view.js';

const DASH = '—';
const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
const pad = (n) => String(n).padStart(2, '0');

// 清單上每張 spec 的合計＋輸出（summary.cost：flowTotal、flowOutput、devTotal、devOutput）
export function costListText(cost) {
  if (!cost || typeof cost !== 'object') return '';
  const { flowTotal, flowOutput, devTotal, devOutput } = cost;
  if (![flowTotal, flowOutput, devTotal, devOutput].some(isNum)) return '';
  if (!isNum(flowTotal)) return 'token —';
  if (!isNum(devTotal)) return `token 合計 ${fmtTokens(flowTotal)}｜輸出 ${fmtTokens(flowOutput || 0)}（開發段未統計）`;
  return `token 合計 ${fmtTokens(flowTotal + devTotal)}｜輸出 ${fmtTokens((flowOutput || 0) + (devOutput || 0))}`;
}

const COLS = ['calls', 'input', 'cacheWrite', 'cacheRead', 'output', 'total'];
const dashes = () => Array(6).fill(DASH);
const fmtCell = (n) => (isNum(n) ? fmtTokens(n) : DASH);
const rowTotal = (x) => (isNum(x.total) ? x.total : [x.input, x.cacheWrite, x.cacheRead, x.output].every(isNum) ? x.input + x.cacheWrite + x.cacheRead + x.output : null);
// 一列原始值（calls、input、cacheWrite、cacheRead、output、total）；缺值是 null
const rawOf = (x) => (x && typeof x === 'object' ? [x.calls, x.input, x.cacheWrite, x.cacheRead, x.output, rowTotal(x)].map((n) => (isNum(n) ? n : null)) : Array(6).fill(null));
const cellsOf = (raw) => raw.map((n, i) => (n === null ? DASH : i === 0 ? String(n) : fmtTokens(n)));
const sNum = (id) => { const m = /^S(\d+)/.exec(String(id)); return m ? Number(m[1]) : Infinity; };

// 切片成本表：[{ label, cells[6] }]，cells 依序 calls、輸入、快取寫入、快取讀取、輸出、合計
export function costRows(run) {
  const rows = [];
  const calls = Array.isArray(run?.calls) ? run.calls : null;
  if (!calls) rows.push({ label: '需求流程', cells: dashes() });
  else if (run.tokensUnknown) rows.push({ label: '需求流程', cells: [String(calls.length), ...Array(5).fill(DASH)] });
  else {
    const s = (k) => calls.reduce((a, c) => a + (isNum(c?.[k]) ? c[k] : 0), 0);
    const flow = { calls: calls.length, input: s('input'), cacheWrite: s('cacheWrite'), cacheRead: s('cacheRead'), output: s('output') };
    rows.push({ label: '需求流程', cells: cellsOf(rawOf(flow)) });
  }
  const dc = run?.devCost;
  if (!dc) {
    for (const label of ['主對話', '收尾與驗收', '未歸屬', '開發段合計']) rows.push({ label, cells: dashes() });
    return rows;
  }
  const slices = (Array.isArray(dc.slices) ? dc.slices : []).slice().sort((a, b) => sNum(a?.id) - sNum(b?.id));
  const parts = [...slices.map((x) => [String(x?.id), x]), ['主對話', dc.main], ['收尾與驗收', dc.finish], ['未歸屬', dc.unassigned]];
  const sum = COLS.map(() => null);
  for (const [label, x] of parts) {
    const raw = rawOf(x);
    raw.forEach((n, i) => { if (n !== null) sum[i] = (sum[i] || 0) + n; });
    rows.push({ label, cells: cellsOf(raw) });
  }
  rows.push({ label: '開發段合計', cells: dc.agent === 'claude' ? cellsOf(sum) : dashes() });
  return rows;
}

// ISO 8601 → 本地時區 YYYY-MM-DD HH:mm
export function fmtLocalTime(at) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 詳情頁成本表上方的狀態與口徑註明（一行一個字串）
export function costStatus(run) {
  const lines = [];
  const dc = run?.devCost;
  const od = run?.outcome?.dev;
  if (!dc && od) lines.push(`舊紀錄：開發整輪合計 ${fmtCell(rowTotal(od))}（沒有切片明細）`);
  else if (!dc) lines.push('還沒有開發用量（只統計 claude 對話，收尾後才有）');
  else if (dc.agent !== 'claude') lines.push('—（開發段只統計 claude）');
  else if (dc.complete === false) lines.push('不完整（部分對話缺檔）');
  if (dc && Number(dc.rounds) > 1) lines.push(`共 ${dc.rounds} 輪；報告用量統計只含最後一輪`);
  if (dc) lines.push(`統計於 ${fmtLocalTime(dc.at)}`);
  if (run?.tokensUnknown === true) lines.push('需求流程 token —');
  return lines;
}
