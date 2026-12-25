// AI 配色：只開 WebSearch／WebFetch（不給讀寫檔與 Bash），結果由 app 正規化並修正對比後才存成自訂模板。
import { parseJsonLoose } from './claude.js';
import { runBackground } from './bgjobs.js';
import { THEMES, THEME_VARS, HEX_RE, fixContrast, contrastRatio } from './themes.js';

export function buildThemePrompt(keyword) {
  const vars = THEME_VARS.map(([k, use]) => `- ${k}：${use}`).join('\n');
  const bases = THEMES.map((t) => `${t.key}（${t.name}，${t.kind}）`).join('、');
  return `你是 UI 配色設計師。請為一個「左側欄＋中間終端機＋右側資訊欄」的桌面工具設計一套配色，風格關鍵詞：「${keyword}」。

步驟：
1. 用 WebSearch／WebFetch 查這個關鍵詞對應的產品、品牌、主題或設計系統的實際色碼（優先官方設計系統、品牌指南、主題原始碼；查不到才用可信的第三方整理）。
2. 依查到的色票，把下列 20 個變數全部填上 #rrggbb：
${vars}
3. 規則：
- 關鍵詞若沒指定深淺，依該產品本身常見的外觀決定 dark 或 light。
- 所有字色（fg、fg2、dim、accent、ok、warn、danger、c-*）在它落的底色上，WCAG 對比要 ≥4.5:1；on-accent 放在 accent 上也要 ≥4.5。
- 語意固定：warn＝黃／琥珀（用量 ≥65%），danger＝紅（≥85%、刪除），ok＝綠；accent 不要跟 warn、danger 同色系。
- c-me、c-claude、c-ext 三者與 dim 要一眼分得出來（不同色相）。
- base 從這些內建模板挑最接近的一個 key：${bases}

只輸出一個 JSON 物件（不要 code fence、不要其他文字）：
{"name":"<模板名稱，繁中或原文，20 字內>","kind":"dark|light","base":"<內建模板 key>","mood":"<一句話描述氣質與取色來源，繁體中文>","sources":["<查到色碼的網址，1–3 個>"],"colors":{"bg":"#rrggbb", ...20 個變數全部...}}`;
}

// 回傳 { name, base, c, mood, sources, fixed, missing, warnings }
export async function generateAiTheme(keyword, { signal, progress = () => {} } = {}) { // 模型＝執行那個 agent 的 toolModel（bgjobs.js 的 modelFor）
  const kw = String(keyword || '').trim().slice(0, 80);
  if (!kw) throw new Error('請輸入風格關鍵詞');
  progress('上網查色票並配色中（約 1–3 分鐘）…');
  const { text: raw } = await runBackground('aitheme', { prompt: buildThemePrompt(kw), signal });
  const j = parseJsonLoose(raw);
  if (!j || typeof j.colors !== 'object' || !j.colors) throw new Error('AI 回傳的格式不正確');
  progress('檢查對比並修正…');
  const base = THEMES.find((t) => t.key === j.base) || THEMES.find((t) => t.kind === (j.kind === 'light' ? 'light' : 'dark')) || THEMES[0];
  const c = {}; let missing = 0;
  for (const [k] of THEME_VARS) { if (HEX_RE.test(j.colors[k])) c[k] = j.colors[k].toLowerCase(); else { c[k] = base.c[k]; missing++; } }
  const { c: fixedC, fixed } = fixContrast(c);
  const warnings = [];
  if (contrastRatio(fixedC.fg, fixedC.bg) < 4.5) warnings.push('主要文字對比仍不足');
  return {
    name: String(j.name || kw).trim().slice(0, 40) || kw, base: base.key, c: fixedC,
    mood: String(j.mood || '').slice(0, 200), sources: (Array.isArray(j.sources) ? j.sources : []).filter((u) => /^https?:\/\//.test(u)).slice(0, 3),
    fixed, missing, warnings,
  };
}
