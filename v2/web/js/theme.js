// theme.js — 配色模板：內建（伺服器給）＋自訂（settings.customThemes）
import { S, plug } from './store.js';

// 核心只有深色／淺色；其他模板屬於「配色模板」插件。插件關閉時不改 settings.theme（打開就回原模板），只是畫面退回深色。
export const CORE_THEMES = ['dark', 'light'];
// 使用者包的配色（T-011 D1）跟著包自己的開關，不跟「配色模板」插件；伺服器只給開著的包（/api/settings 的 themes.packs）
const packThemeList = () => (S.themes.packs || []).filter((t) => plug.switch(t.pack)).map((t) => ({ key: t.id, name: t.name, kind: 'pack', c: t.c, base: t.base, pack: t.pack }));
export const themeList = () => [...(plug.on('themes.themes') ? [
  ...(S.themes.list || []),
  ...(S.settings.customThemes || []).map((t) => ({ key: t.id, name: t.name, kind: 'custom', c: t.c, base: t.base })),
] : (S.themes.list || []).filter((t) => CORE_THEMES.includes(t.key))), ...packThemeList()];
export const findTheme = (k) => themeList().find((t) => t.key === k);

const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const lum = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
export const isLightColor = (hex) => lum(hex) > 0.4;

// 分享格式：{ ccTheme: 1, name, base, colors:{20 色} }；匯入也收這種物件的陣列
export const exportThemeJson = (t) => JSON.stringify({ ccTheme: 1, name: t.name, base: t.base, colors: t.c }, null, 2);
export function parseThemeImport(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('不是有效的 JSON'); }
  const items = Array.isArray(data) ? data : [data];
  const keys = (S.themes.vars || []).map(([k]) => k);
  const out = [];
  for (const it of items) {
    const colors = it && typeof it === 'object' ? (it.colors || it.c) : null;
    if (!colors || typeof colors !== 'object') continue;
    const c = {}; let hit = 0;
    for (const k of keys) if (/^#[0-9a-f]{6}$/i.test(colors[k])) { c[k] = colors[k].toLowerCase(); hit++; }
    if (!hit) continue;
    const base = findTheme(it.base) && findTheme(it.base).kind !== 'custom' ? it.base : 'dark';
    for (const k of keys) c[k] ||= findTheme(base).c[k]; // 缺的色沿用底稿（伺服器也會再補一次）
    out.push({ name: String(it.name || '匯入的模板').trim().slice(0, 40) || '匯入的模板', base, c, missing: keys.length - hit });
  }
  if (!out.length) throw new Error('找不到可用的配色（需要 colors 物件，色碼格式 #rrggbb）');
  return out;
}

// inline 變數蓋過 style.css 的 data-theme 預設；終端讀 --term-bg／--fg，所以之後要呼叫 applyTermSettings
export function applyThemeVars(c) {
  const st = document.body.style;
  for (const [k, v] of Object.entries(c)) st.setProperty('--' + k, v);
  st.setProperty('--shadow', `0 12px 40px rgba(0,0,0,${isLightColor(c.bg) ? '.18' : '.55'})`);
  document.body.dataset.theme = isLightColor(c.bg) ? 'light' : 'dark'; // 只給 CSS 預設值當退路；實際顏色以 inline 變數為準
}
export function applyCurrentTheme() {
  const t = findTheme(S.settings.theme) || findTheme('dark');
  if (t) applyThemeVars(t.c); else document.body.dataset.theme = S.settings.theme === 'light' ? 'light' : 'dark';
}
