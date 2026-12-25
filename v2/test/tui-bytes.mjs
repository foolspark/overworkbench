// T-002 #77：比對 claude 分頁送進 PTY 的位元組（Electron 自檢＋假 claude 錄下來的）與基準快照 tui-bytes.snap.json。
// 錄法（拋棄式 CC_HOME；FAKE_CLAUDE_LOG 讓假 claude 以 raw mode 原樣記下收到的每一塊）：
//   node v2/test/fixtures.js <空資料夾>
//   node v2/test/tui-bytes.mjs --prepare <該資料夾>   # 給示範對話補一筆 75% 的用量（hide 段量資訊欄的「壓縮對話」按鈕要用）
//   CC_HOME=<該資料夾> CC_BOOT_TEST=1 CC_NO_UPDATE_CHECK=1 CC_NO_FIRST_RUN=1 CC_BOOT_RESULT=<結果檔> CC_BOOT_SHOT=<截圖資料夾> \
//     CC_BOOT_SHOT_SCRIPT=v2/test/tui-bytes.boot.json CC_CLAUDE_BIN=$PWD/v2/test/fake-claude-tui.cjs FAKE_CLAUDE_LOG=<log> npx electron electron/main.js
//   node v2/test/tui-bytes.mjs <log>            # 與快照相同 → 結束碼 0
//   node v2/test/tui-bytes.mjs <log> --update   # 刻意改了送出的位元組才重錄
// 腳本做的事（依序）：動作列「壓縮對話」「切換模式」、runAction 內容用量／切換模型／重新命名／思考強度／顧問模型、
// inject 多行、inject 只填入、Shift+Enter、Ctrl+Enter、Ctrl+C、inject（沒有草稿）、貼一張 png、模型選單切到最後一個、動作列「清空對話」。
// 第二段 hide（AC3.3，不送 PTY）：開一筆用量 75% 的示範對話（要先 --prepare），量動作列、「更多」、命令面板搜「壓縮」、#usage 選單、資訊欄的「壓縮對話」按鈕 → 把分頁的 tui 換成沒有 compact／context 的測試 profile 再量一次，結果在 <截圖資料夾>/hide.json。
// 貼圖的上傳路徑每次不同（含 CC_HOME），換成 <IMAGE>。不記時間間隔：間隔由 tui-profile.test.js 的 injectPlan 快照鎖住。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const snapFile = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tui-bytes.snap.json');
const [log, flag] = process.argv.slice(2);
if (log === '--prepare') {
  // 每筆示範對話尾端補一則帶 usage 的 assistant 訊息（150k tokens），分母記成 claude 回報的 200k → 資訊欄 CONTEXT 75%（≥ 65% 才有「壓縮對話」）
  const home = flag; const proj = path.join(home, 'projects'); const ctx = path.join(home, 'cc-client', 'ctx');
  fs.mkdirSync(ctx, { recursive: true }); let n = 0;
  for (const d of fs.readdirSync(proj)) for (const f of fs.readdirSync(path.join(proj, d))) {
    if (!f.endsWith('.jsonl')) continue; const id = f.slice(0, -6);
    fs.appendFileSync(path.join(proj, d, f), JSON.stringify({ type: 'assistant', sessionId: id, timestamp: new Date().toISOString(), message: { role: 'assistant', model: 'claude-test', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 150000 } } }) + '\n');
    fs.writeFileSync(path.join(ctx, id + '.json'), JSON.stringify({ size: 200000, at: Date.now() })); n++;
  }
  console.log(`已補用量：${n} 筆對話`); process.exit(0);
}
if (!log) { console.error('用法：node v2/test/tui-bytes.mjs <FAKE_CLAUDE_LOG 檔> [--update]'); process.exit(2); }
const got = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).d)
  .map((d) => d.replace(/\x1b\[200~\S+\/paste-images\/[^ ]+\.png \x1b\[201~/g, '\x1b[200~<IMAGE> \x1b[201~'));
if (flag === '--update') { fs.writeFileSync(snapFile, JSON.stringify(got, null, 1) + '\n'); console.log(`已更新 ${snapFile}（${got.length} 塊）`); process.exit(0); }
const want = JSON.parse(fs.readFileSync(snapFile, 'utf8'));
// PTY 可能把相鄰的寫入併成一塊或拆開：比對串接後的位元組流，另外列出分塊差異供參考
const a = got.join(''), b = want.join('');
if (a === b) { console.log(`與基準相同：${got.length} 塊、${a.length} 字元${got.length === want.length ? '' : `（分塊數不同：基準 ${want.length}）`}`); process.exit(0); }
let i = 0; while (i < a.length && a[i] === b[i]) i++;
console.error(`與基準不同：第 ${i} 個字元起\n  得到：${JSON.stringify(a.slice(i, i + 80))}\n  基準：${JSON.stringify(b.slice(i, i + 80))}`);
process.exit(1);
