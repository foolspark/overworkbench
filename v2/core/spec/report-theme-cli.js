// v2/core/spec/report-theme-cli.js — 換開發報告的版面：從定案的報告 html 抽出樣式與互動 JS，存成 report.js 用的範本，再檢查產生器的輸出對不對得上。
// 用法：node v2/core/spec/report-theme-cli.js --from <定案的報告 html>   抽出並覆寫 report-theme/theme.css、theme.js，接著做走樣檢查
//       node v2/core/spec/report-theme-cli.js --check                  只做走樣檢查
// 定案稿可以是手改過的產生器輸出（帶 id="cc-report-css"／"cc-report-js"），也可以是手寫的 html（取第一個 <style> 與第一個內嵌 <script>）。
// 走樣檢查列出範本用到、產生器輸出卻沒有的 class 與 id；有缺時結束碼 1：只換配色、間距、互動不會缺，新增或改名元素時要照清單改 report.js 的 html 組裝。
import fs from 'node:fs';
import path from 'node:path';
import { extractTheme, themeDrift, sampleReport, readTheme, THEME_CSS, THEME_JS } from './report/report-theme.js';

const args = process.argv.slice(2);
const fromAt = args.indexOf('--from');
if (fromAt < 0 && !args.includes('--check')) { console.error('用法：node report-theme-cli.js --from <定案的報告 html>｜--check'); process.exit(2); }
if (fromAt >= 0) {
  const src = args[fromAt + 1];
  let html;
  try { html = fs.readFileSync(path.resolve(src || ''), 'utf8'); } catch (e) { console.error(`讀不到定案稿：${e.message}`); process.exit(2); }
  const { css, js } = extractTheme(html);
  if (!css || !js) { console.error(`定案稿裡找不到${css ? '' : ' <style>'}${js ? '' : ' 內嵌 <script>'}`); process.exit(2); }
  fs.mkdirSync(path.dirname(THEME_CSS), { recursive: true });
  fs.writeFileSync(THEME_CSS, css.replace(/^\r?\n/, ''));
  fs.writeFileSync(THEME_JS, js.replace(/^\r?\n/, ''));
  console.log(`已更新範本：${path.basename(THEME_CSS)} ${css.length} 字元、${path.basename(THEME_JS)} ${js.length} 字元`);
}
const d = themeDrift({ ...readTheme(), html: sampleReport() });
const lines = [['範本 CSS 用到、輸出沒有的 class', d.css], ['JS 會找、輸出沒有的 id', d.jsIds], ['JS 選擇器用到、輸出沒有的 class', d.jsClasses]].filter(([, v]) => v.length);
if (!lines.length) { console.log('走樣檢查通過：範本用到的 class 與 id，產生器的輸出都有'); process.exit(0); }
console.log('走樣檢查沒過，要照清單改 v2/core/spec/report/report.js 的 html 組裝（或把範本裡不用的規則拿掉）：');
for (const [k, v] of lines) console.log(`- ${k}（${v.length}）：${v.join(' ')}`);
process.exit(1);
