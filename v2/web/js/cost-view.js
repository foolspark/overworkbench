// 背景工作用量的顯示文字（#124，T-002 AC10.4；改顯示 token 量）：tokensUnknown＝有一步的 runner 沒回報 token（gemini）→ 一律「—」，
// 不顯示部分加總；沒有 tokens 欄位的舊紀錄不顯示。純邏輯，不碰 DOM；回傳純文字，放進 HTML 時照舊經 esc()。
const UNKNOWN = 'token —';

// 1234 → 1.2K、1234567 → 1.2M
export const fmtTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(Math.round(n)));

const tokenText = (r) => (r.tokensUnknown ? UNKNOWN : r.tokens && (r.tokens.in || r.tokens.out) ? `token 輸入 ${fmtTokens(r.tokens.in)}／輸出 ${fmtTokens(r.tokens.out)}` : '');

// spec 面板標題列：接在狀態徽章後，自帶前導「｜」
export const specCostText = (r) => { const t = tokenText(r); return t ? `｜${t}` : ''; };

// 一次問完的紀錄卡：其中一個欄位，由呼叫端 filter(Boolean).join('｜')
export const grillCostText = tokenText;
