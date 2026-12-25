// 假的系統憑證庫（T-002 R18；CC_KEYSTORE_BIN 指向這支）：測試與自檢用，不碰真的鑰匙圈／認證管理員／secret-tool。
// 用法：fake-keystore.cjs get|set|del <服務> <帳號>；set 的值只從 stdin 讀。狀態都放在 FAKE_KEYSTORE_DIR（沒設就直接失敗）：
//   calls.log  每次呼叫一行 argv 的 JSON（測試用它斷言「argv 裡沒有值」與呼叫次數）；不記 stdin
//   items/     一筆一個檔（檔名＝服務__帳號，':' 換成 '_'），內容＝值
//   mode       空＝正常；fail＝結束碼 1，並把 stdin 原樣回顯到 stderr（測試錯誤訊息有沒有遮值）；hang＝不結束（等逾時）
// get 找不到＝結束碼 44（與 macOS security 相同）；del 找不到也是 44。
const fs = require('fs');
const path = require('path');

const DIR = process.env.FAKE_KEYSTORE_DIR;
if (!DIR) { process.stderr.write('fake-keystore: FAKE_KEYSTORE_DIR not set\n'); process.exit(2); }
const [op, service, account] = process.argv.slice(2);
fs.mkdirSync(path.join(DIR, 'items'), { recursive: true });
fs.appendFileSync(path.join(DIR, 'calls.log'), JSON.stringify(process.argv.slice(2)) + '\n');

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const mode = (read(path.join(DIR, 'mode')) || '').trim();
if (!['get', 'set', 'del'].includes(op) || !service || !account) { process.stderr.write('usage: get|set|del <service> <account>\n'); process.exit(2); }
const item = path.join(DIR, 'items', `${service}__${account}`.replace(/[^A-Za-z0-9._-]/g, '_'));

let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { stdin += d; });
process.stdin.on('end', () => {
  if (mode === 'hang') { setInterval(() => {}, 1000); return; }
  if (mode === 'fail') { process.stderr.write(`fake-keystore: cannot ${op} item, input was: ${stdin}\n`); process.exit(1); }
  if (op === 'set') { fs.writeFileSync(item, stdin, 'utf8'); return; }
  const v = read(item);
  if (v === null) { process.stderr.write('fake-keystore: The specified item could not be found.\n'); process.exit(44); }
  if (op === 'get') process.stdout.write(v);
  else fs.rmSync(item, { force: true });
});
