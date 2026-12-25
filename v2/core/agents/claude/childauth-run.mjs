// claude 轉接程式（CC-126，說明見 childauth.js）：argv＝<真的 claude> ...參數。
// 補上登入方式的環境後原樣執行真的 claude（stdio 直通、結束碼照傳）；金鑰只進子行程環境，不輸出、不寫檔。
import { spawn } from 'node:child_process';
import { resolveChildEnv } from './childauth.js';

const [real, ...args] = process.argv.slice(2);
const env = await resolveChildEnv(process.env, { real });
const node = /\.(c|m)?js$/i.test(real || '');
const child = spawn(node ? process.execPath : real, node ? [real, ...args] : args, { stdio: 'inherit', env });
child.on('error', (e) => { process.stderr.write(`claude 轉接：啟動不了 ${real}（${e.code || 'error'}）\n`); process.exit(127); });
child.on('exit', (code, sig) => process.exit(code ?? (sig ? 1 : 0)));
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => {}); // 交給子行程處理（同一個行程群組都會收到）
