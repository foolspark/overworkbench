// 產生 v2/web/icons.svg：從 lucide-static 的 icons/ 只挑 NAMES 列的圖示，包成 <symbol id="i-名稱">，
// 伺服器回 index.html 時整份內嵌（<!--ICONS-->），前端用 util.js 的 icon()／iconHtml() 引用。
// 用法：npm pack lucide-static → 解開 → node tools/icons.mjs <解開的 package 資料夾>
// 加圖示：把名稱加進 NAMES 重跑；名稱以 https://lucide.dev/icons 為準。授權全文同步寫到 v2/web/icons.LICENSE。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const NAMES = [
  // 通用
  'archive', 'archive-restore', 'arrow-down', 'arrow-down-to-line', 'arrow-left', 'arrow-right', 'arrow-up', 'blocks', 'bot', 'brain', 'brush-cleaning', 'bug', 'chart-column', 'check', 'chevron-down',
  'chevron-left', 'chevron-right', 'chevron-up', 'circle', 'circle-check', 'circle-dashed', 'circle-help', 'circle-x', 'clipboard-list', 'clipboard-paste',
  'compass', 'copy', 'cpu', 'download', 'ellipsis', 'eraser', 'eye', 'eye-off', 'file', 'file-text', 'flag', 'flask-conical', 'folder-open', 'gauge', 'git-branch', 'globe',
  'graduation-cap', 'grip-vertical', 'house-arrow-right', 'image', 'import', 'info', 'keyboard', 'library', 'lightbulb', 'link', 'loader-circle', 'menu', 'monitor',
  'notebook-pen', 'palette', 'pencil', 'pin', 'pin-off', 'play', 'pause', 'plus', 'puzzle', 'refresh-cw', 'rotate-ccw', 'save', 'scan-search',
  'search', 'send', 'settings', 'share', 'shrink', 'sliders-horizontal', 'sparkles', 'star', 'star-off', 'swatch-book', 'text-select', 'trash-2',
  'triangle-alert', 'user', 'user-star', 'wand-sparkles', 'wrench', 'x', 'zap',
  // agent 徽章（T-002 #82，adapter 的 badge.icon）：claude＝bot（上面已有）、codex＝square-terminal、gemini＝sparkle
  'square-terminal', 'sparkle',
  // 乾淨的 Terminal 分頁（docs/AI/terminal.md）：徽章與入口；square-terminal 是 codex 的徽章，不共用
  'terminal',
];

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, '..', 'v2', 'web', 'icons.svg');

function build(pkg) {
  const version = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')).version;
  const syms = [...new Set(NAMES)].sort().map((n) => {
    const src = fs.readFileSync(path.join(pkg, 'icons', n + '.svg'), 'utf8');
    const inner = src.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').trim().split('\n').map((l) => l.trim()).join('');
    return `<symbol id="i-${n}" viewBox="0 0 24 24">${inner}</symbol>`;
  });
  const head = `<!-- Lucide v${version}（ISC，部分衍生自 Feather，MIT）https://lucide.dev ；授權全文見 icons.LICENSE。由 tools/icons.mjs 產生，勿手改。 -->`;
  fs.writeFileSync(OUT, `${head}\n<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden">\n${syms.join('\n')}\n</svg>\n`);
  fs.copyFileSync(path.join(pkg, 'LICENSE'), path.join(path.dirname(OUT), 'icons.LICENSE'));
  console.log(`icons.svg：${syms.length} 個圖示（lucide-static v${version}）`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) { console.error('用法：node tools/icons.mjs <lucide-static 套件資料夾>'); process.exit(1); }
  build(path.resolve(process.argv[2]));
}
