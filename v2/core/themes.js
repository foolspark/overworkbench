// 內建配色模板的單一來源。每個模板 20 個 CSS 變數，對應 v2/web/style.css 的 body 變數；key 'dark'／'light' 沿用舊設定值。

export const THEME_VARS = [
  ['bg', '最底層背景（視窗底、頂列）'],
  ['bg2', '側欄／資訊欄底'],
  ['panel', '卡片、輸入框、選單、對話框'],
  ['panel2', '次層面板、用量條軌道、作用中分頁'],
  ['line', '邊框、分隔線'],
  ['hover', '滑過列的底色'],
  ['fg', '主要文字、終端前景'],
  ['fg2', '標題、強調文字'],
  ['dim', '次要文字（路徑、時間、說明）'],
  ['accent', '強調色：按鈕、連結、選取；用量正常（<65%）；分頁未讀點'],
  ['on-accent', '強調色底上的文字'],
  ['ok', '成功、活著的終端點、待辦「完成」'],
  ['warn', '用量 ≥65%（黃）；分頁輸出中（轉圈／脈動點）；待辦「等待」'],
  ['danger', '用量 ≥85%（紅）；刪除、錯誤、待辦 bug／高優先'],
  ['term-bg', 'xterm 終端背景'],
  ['c-me', '待辦負責人：〔我〕'],
  ['c-claude', '待辦負責人：〔Claude〕'],
  ['c-ext', '待辦負責人：〔外部〕；類型「回報」'],
  ['c-slate', '待辦狀態「待辦」'],
  ['c-teal', '待辦狀態「進行中」；類型「執行」'],
];

// kind：dark 深色／light 淺色／neutral 中性（幾乎無色偏的灰階，深淺皆有）；src 為出處，沒寫的是依該產品氣質自配的近似值
export const THEMES = [
  {
    key: 'dark', kind: 'dark', name: 'Nord（預設）', src: 'https://www.nordtheme.com/docs/colors-and-palettes', mood: 'Nord：北極冷灰藍、低彩度、整體偏亮的深色；強調用 nord8 冰藍。nord11 紅和 nord3 灰在面板上不到 4.5，提亮成 #f09aa1／#bfbfc4。App 的預設主題。',
    c: { bg: '#242933', bg2: '#2e3440', panel: '#3b4252', panel2: '#434c5e', line: '#4c566a', hover: '#3f4758', fg: '#d8dee9', fg2: '#eceff4', dim: '#bfbfc4', accent: '#88c0d0', 'on-accent': '#242933', ok: '#a3be8c', warn: '#ebcb8b', danger: '#f09aa1', 'term-bg': '#2e3440', 'c-me': '#e0a08a', 'c-claude': '#7ec3dc', 'c-ext': '#d49bd0', 'c-slate': '#9fb8d6', 'c-teal': '#8fc9c8' },
  },
  {
    key: 'unity', name: '仿 Unity', mood: 'Unity Pro 深色皮：無色偏的中性灰階、面板偏亮、終端最暗；選取用 Unity 的鋼藍，警告／錯誤沿用 Console 的黃與紅。',
    c: { bg: '#1e1e1e', bg2: '#282828', panel: '#363636', panel2: '#3f3f3f', line: '#4d4d4d', hover: '#424242', fg: '#d2d2d2', fg2: '#f0f0f0', dim: '#a3a3a3', accent: '#6aa6ec', 'on-accent': '#0f1c2b', ok: '#7cc77c', warn: '#ffc23d', danger: '#ff7a70', 'term-bg': '#191919', 'c-me': '#e9c46a', 'c-claude': '#55c6dc', 'c-ext': '#bd9cf2', 'c-slate': '#a2abbd', 'c-teal': '#52c7ad' },
  },
  {
    key: 'rider', name: '仿 Rider', mood: 'JetBrains New UI Dark：編輯區最深、工具視窗略亮、帶一點冷藍灰；強調用 JetBrains 連結藍，語意色取自 IDE 的語法色（數字青、欄位紫、註解金）。',
    c: { bg: '#1e1f22', bg2: '#25262a', panel: '#2b2d30', panel2: '#393b40', line: '#43454a', hover: '#35373b', fg: '#dfe1e5', fg2: '#f4f5f7', dim: '#9a9ea6', accent: '#6496f8', 'on-accent': '#0c1424', ok: '#6abf6f', warn: '#f2c55c', danger: '#f7626f', 'term-bg': '#1e1f22', 'c-me': '#e3b866', 'c-claude': '#33b3bf', 'c-ext': '#cf87c3', 'c-slate': '#97a3bb', 'c-teal': '#4dbfa6' },
  },
  {
    key: 'brave', name: '仿 Brave', mood: 'Brave 深色：深海軍藍底、Leo 設計系統的靛紫強調；招牌獅子橘用在危險色（≥85%、刪除），讓品牌色出現在最該注意的地方。',
    c: { bg: '#0f1117', bg2: '#161821', panel: '#1d202c', panel2: '#272a38', line: '#353a4f', hover: '#262a39', fg: '#d6d9e6', fg2: '#f4f5fa', dim: '#9095ad', accent: '#8f94ff', 'on-accent': '#0f1117', ok: '#5ccf8f', warn: '#ffc53d', danger: '#ff6a42', 'term-bg': '#0b0d12', 'c-me': '#f4cf6b', 'c-claude': '#4fd1e6', 'c-ext': '#d38bff', 'c-slate': '#98a0bd', 'c-teal': '#3fd0b8' },
  },
  // ── 取自公開的主題／設計系統色票（src 為出處），為過 AA 而提亮的色碼在 mood 註明 ──
  {
    key: 'dracula', name: 'Dracula', src: 'https://spec.draculatheme.com/', mood: 'Dracula：灰紫底、高彩度螢光色；強調用招牌紫，〔我〕用 Dracula 橘和用量黃錯開。註解色 #6272a4 太暗，次要文字提亮成 #a4acd4。',
    c: { bg: '#191a21', bg2: '#21222c', panel: '#2d2f3d', panel2: '#383a4c', line: '#44475a', hover: '#353748', fg: '#f8f8f2', fg2: '#ffffff', dim: '#a4acd4', accent: '#bd93f9', 'on-accent': '#191a21', ok: '#50fa7b', warn: '#f1fa8c', danger: '#ff6e6e', 'term-bg': '#282a36', 'c-me': '#ffb86c', 'c-claude': '#8be9fd', 'c-ext': '#ff79c6', 'c-slate': '#a9b1d6', 'c-teal': '#6ff0cf' },
  },
  {
    key: 'github', name: 'GitHub Dark', src: 'https://unpkg.com/@primer/primitives@11.10.0/dist/css/functional/themes/dark.css', mood: 'GitHub Dark（Primer 設計系統）：近黑的冷藍底、乾淨中性；強調用 Primer 藍 #4493f8，語意色直接取 Primer 的 success／attention／danger／done。',
    c: { bg: '#010409', bg2: '#0d1117', panel: '#151b23', panel2: '#212830', line: '#3d444d', hover: '#262c36', fg: '#e6edf3', fg2: '#f0f6fc', dim: '#9198a1', accent: '#4493f8', 'on-accent': '#010409', ok: '#3fb950', warn: '#d29922', danger: '#f85149', 'term-bg': '#0d1117', 'c-me': '#e3b341', 'c-claude': '#39c5cf', 'c-ext': '#ab7df8', 'c-slate': '#9aa7b8', 'c-teal': '#2fbfa4' },
  },
  {
    key: 'discord', name: '仿 Discord', src: 'https://open-design.ai/systems/discord/', mood: 'Discord 深色：中灰偏藍的聊天室底、Blurple 強調，親切、社群感。原 Blurple #5865f2 當文字不到 4.5，強調色提亮成 #9098f5；色碼為第三方整理，非官方。',
    c: { bg: '#1e1f22', bg2: '#2b2d31', panel: '#313338', panel2: '#383a40', line: '#45474e', hover: '#35373c', fg: '#dbdee1', fg2: '#f2f3f5', dim: '#b5bac1', accent: '#9098f5', 'on-accent': '#13142a', ok: '#3fc27a', warn: '#f0b232', danger: '#f87b7d', 'term-bg': '#1e1f22', 'c-me': '#faa61a', 'c-claude': '#00a8fc', 'c-ext': '#eb6fb5', 'c-slate': '#a3abbd', 'c-teal': '#2dc7a7' },
  },
  // ── 淺色：白底上的語意色一律壓暗到 4.5 以上（黃改琥珀褐），〔我〕用橘褐和用量琥珀錯開 ──
  {
    key: 'github-light', kind: 'light', name: 'GitHub Light', src: 'https://unpkg.com/@primer/primitives@11.10.0/dist/css/functional/themes/light.css', mood: 'GitHub Light（Primer 設計系統）：純白卡片、淺灰底、冷靜俐落；語意色直接取 Primer 的 accent／success／attention／danger／done／severe。',
    c: { bg: '#eff2f5', bg2: '#f6f8fa', panel: '#ffffff', panel2: '#eaeef2', line: '#d1d9e0', hover: '#e6eaef', fg: '#1f2328', fg2: '#010409', dim: '#59636e', accent: '#0969da', 'on-accent': '#ffffff', ok: '#1a7f37', warn: '#9a6700', danger: '#d1242f', 'term-bg': '#ffffff', 'c-me': '#bc4c00', 'c-claude': '#1b7c83', 'c-ext': '#8250df', 'c-slate': '#4f6a8f', 'c-teal': '#0f7b6c' },
  },
  {
    key: 'nord-light', kind: 'light', name: 'Nord Light', src: 'https://www.nordtheme.com/docs/colors-and-palettes', mood: 'Nord Light（Snow Storm）：霧白冷灰、和預設 Nord 同一家族，切換深淺時氣質一致；Frost 藍、Aurora 色在淺底上太淡，全部壓暗後使用。',
    c: { bg: '#d8dee9', bg2: '#e5e9f0', panel: '#eceff4', panel2: '#dde3ec', line: '#c2cad8', hover: '#d5dce7', fg: '#2e3440', fg2: '#1d2128', dim: '#4c566a', accent: '#4a6b94', 'on-accent': '#ffffff', ok: '#456c32', warn: '#83600f', danger: '#a5424c', 'term-bg': '#eceff4', 'c-me': '#9e5434', 'c-claude': '#14708a', 'c-ext': '#8e4585', 'c-slate': '#4f6687', 'c-teal': '#2c7371' },
  },
  {
    key: 'solarized-light', kind: 'light', name: 'Solarized Light', src: 'https://ethanschoonover.com/solarized/', mood: 'Solarized Light：米黃紙張色、低眩光、長時間閱讀不刺眼；原 base00 文字和 blue／yellow 在米底上不到 4.5，改用較深的 base01／base02 並壓暗語意色。',
    c: { bg: '#eee8d5', bg2: '#f5efdc', panel: '#fdf6e3', panel2: '#e9e2cc', line: '#d6cdb1', hover: '#ebe4cf', fg: '#3b4d54', fg2: '#073642', dim: '#5c6e74', accent: '#1f6fb2', 'on-accent': '#fdf6e3', ok: '#566500', warn: '#7f6000', danger: '#c22b28', 'term-bg': '#fdf6e3', 'c-me': '#a83d0e', 'c-claude': '#1b7069', 'c-ext': '#6c4fb0', 'c-slate': '#4e6670', 'c-teal': '#1f7266' },
  },
  {
    key: 'notion', kind: 'light', name: '仿 Notion', mood: 'Notion 風暖白：象牙白底、炭褐文字、幾乎沒有邊框感，像在紙上寫筆記；語意色取 Notion 標籤色的深色版。',
    c: { bg: '#f1efe9', bg2: '#f7f6f3', panel: '#ffffff', panel2: '#efeee9', line: '#e3e1db', hover: '#ebe9e3', fg: '#37352f', fg2: '#191711', dim: '#6b6862', accent: '#1f6fbf', 'on-accent': '#ffffff', ok: '#2f7d4f', warn: '#8c6200', danger: '#c4402f', 'term-bg': '#fbfaf8', 'c-me': '#b0500c', 'c-claude': '#0e7490', 'c-ext': '#8a3fa8', 'c-slate': '#5a6478', 'c-teal': '#1c7a6a' },
  },
  // ── 中性：灰階本身幾乎無色偏，只有強調色與語意色帶顏色 ──
  {
    key: 'graphite', kind: 'neutral', name: '中性石墨', mood: '中性石墨（Material 深色風）：中灰偏亮、對比柔和，介於深淺之間，白天夜裡都不刺眼；強調和語意色用 Material 深色調色盤的粉彩版。',
    c: { bg: '#2a2a2c', bg2: '#313133', panel: '#3a3a3d', panel2: '#444447', line: '#505054', hover: '#404043', fg: '#dedede', fg2: '#f5f5f5', dim: '#b4b4b8', accent: '#8ab4f8', 'on-accent': '#1a1a1c', ok: '#81c995', warn: '#fdd663', danger: '#f6a39c', 'term-bg': '#2a2a2c', 'c-me': '#fcad70', 'c-claude': '#78d9ec', 'c-ext': '#d7aefb', 'c-slate': '#aab4c4', 'c-teal': '#6fd4c0' },
  },
  {
    key: 'light', kind: 'light', doc: false, name: '經典淺色', mood: '早期的淺色主題：保留給已經選用它的人。',
    c: { bg: '#f4f5f9', bg2: '#eceef4', panel: '#ffffff', panel2: '#f0f2f7', line: '#d9dce6', hover: '#e6e9f2', fg: '#2e3240', fg2: '#12141c', dim: '#7a8095', accent: '#3d6fe0', 'on-accent': '#ffffff', ok: '#3f8f3a', warn: '#b5770f', danger: '#d13b5a', 'term-bg': '#fbfbfd', 'c-me': '#9a6f00', 'c-claude': '#0b7c9c', 'c-ext': '#7a4fd0', 'c-slate': '#5a6890', 'c-teal': '#0f8a7a' },
  },
];
for (const t of THEMES) t.kind ||= 'dark';
export const KIND_NAME = { dark: '深色', light: '淺色', neutral: '中性' };

// ── 對比（WCAG）與自動修正：AI 產生的配色常有字色不夠清楚，存檔前往白／黑推到 ≥4.5 ──
const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const rgbOf = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
export const luminance = (h) => { const [r, g, b] = rgbOf(h).map((v) => lin(v / 255)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrastRatio = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const mix = (h, to, t) => '#' + rgbOf(h).map((v, i) => Math.round(v + (rgbOf(to)[i] - v) * t).toString(16).padStart(2, '0')).join('');
// [字色, 底色]：字色會落在哪些底上
export const TEXT_PAIRS = [['fg', 'bg'], ['fg', 'bg2'], ['fg', 'panel'], ['fg', 'term-bg'], ['fg2', 'panel2'], ['dim', 'panel'], ['dim', 'bg2'],
  ['accent', 'panel'], ['on-accent', 'accent'], ['warn', 'panel'], ['danger', 'panel'], ['ok', 'panel'],
  ['c-me', 'bg2'], ['c-claude', 'bg2'], ['c-ext', 'bg2'], ['c-slate', 'panel'], ['c-teal', 'panel']];
// 底色不動，只調字色（往遠離底色亮度的方向混白或混黑）
export function fixContrast(colors, min = 4.5) {
  const c = { ...colors }; const orig = { ...colors };
  for (let round = 0; round < 3; round++) {
    let changed = false;
    for (const [f, b] of TEXT_PAIRS) {
      if (contrastRatio(c[f], c[b]) >= min) continue;
      const to = luminance(c[b]) > 0.18 ? '#000000' : '#ffffff';
      let t = 0; let v = c[f];
      while (contrastRatio(v, c[b]) < min && t < 1) { t = Math.min(1, t + 0.04); v = mix(c[f], to, t); }
      c[f] = v; changed = true;
    }
    if (!changed) break;
  }
  const fixed = Object.keys(c).filter((k) => c[k] !== orig[k]).map((k) => ({ key: k, from: orig[k], to: c[k] }));
  return { c, fixed };
}

// ── 自訂模板：{ id:'custom-…', name, base, c:{20 色} }，存在 settings.customThemes ──
export const HEX_RE = /^#[0-9a-f]{6}$/i;
// 使用者包的配色 id（T-011 D12）：pack-<包 id>-<原 id>，另立正則、不走自訂模板的 custom-。settings.theme 只驗這個格式（D13）：
// 包存不存在、開沒開由前端（找不到就畫深色）與伺服器（關掉或移除包時改回 dark）另外判斷——settings.js 不能 import plugins.js（循環）
export const PACK_THEME_RE = /^pack-[a-z][a-z0-9-]{0,30}-[a-z0-9][a-z0-9-]{0,40}$/;
export const MAX_CUSTOM = 30;
export const themeByKey = (k) => THEMES.find((t) => t.key === k);
export function normalizeCustomTheme(t) {
  if (!t || typeof t !== 'object') return null;
  const id = typeof t.id === 'string' && /^custom-[a-z0-9]{1,24}$/.test(t.id) ? t.id : null;
  const name = typeof t.name === 'string' ? t.name.trim().slice(0, 40) : '';
  if (!id || !name) return null;
  return { id, name, ...fillTheme(t) };
}
// 補色：20 個變數裡缺漏或格式錯的色沿用底稿（base，不認得＝第一套）；自訂模板與使用者包的配色共用（T-011 D12：包配色只重用這段，不用 custom- 的 id 檢查）
export function fillTheme(t) {
  const base = themeByKey(t?.base) || THEMES[0];
  const src = t?.c && typeof t.c === 'object' ? t.c : {};
  const c = {};
  for (const [k] of THEME_VARS) c[k] = HEX_RE.test(src[k]) ? src[k].toLowerCase() : base.c[k];
  return { base: base.key, c };
}
