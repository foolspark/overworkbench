// 假的 tailscale 指令（測試與畫面自檢用，CC_TAILSCALE_BIN 指向這支；不碰真的 tailnet）。
// 狀態都放在 FAKE_TS_DIR 這個資料夾：
//   tailscale-calls.log    每次呼叫的參數（一行一筆）
//   tailscale-status.json  `status --json` 的輸出；檔案不在＝指令失敗（Tailscale 沒在跑）
//   tailscale-serve.json   `serve status --json` 的輸出；檔案不在＝{}。serve 成功／off 會改寫它
//   tailscale-mode         serve 的行為：空＝成功；disabled＝tailnet 沒啟用 Serve（印訊息後不結束）；fail＝失敗；off-fail＝off 失敗；off-hang＝off 不結束
//   tailscale-hang.pids    disabled／off-hang 模式下卡住的行程 PID（本身＋衍生的子行程），讓測試確認逾時後真的都不在了
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const DIR = process.env.FAKE_TS_DIR || __dirname;
const f = (n) => path.join(DIR, n);
const read = (n) => { try { return fs.readFileSync(f(n), 'utf8'); } catch { return null; } };
const args = process.argv.slice(2);
const line = args.join(' ');
fs.appendFileSync(f('tailscale-calls.log'), line + '\n');
const mode = (read('tailscale-mode') || '').trim();

if (line === 'status --json') {
  const out = read('tailscale-status.json');
  if (out === null) { process.stderr.write('failed to connect to local Tailscale service; is Tailscale running?\n'); process.exit(1); }
  process.stdout.write(out);
} else if (line === 'serve status --json') {
  process.stdout.write(read('tailscale-serve.json') ?? '{}');
} else if (args[0] === 'serve' && args.includes('off')) {
  if (mode === 'off-fail') { process.stderr.write('error: failed to remove serve config\n'); process.exit(1); }
  if (mode === 'off-hang') { fs.appendFileSync(f('tailscale-hang.pids'), `${process.pid}\n`); setInterval(() => {}, 1000); return; }
  fs.writeFileSync(f('tailscale-serve.json'), '{}');
} else if (args[0] === 'serve' && args[1] === '--bg') {
  const port = (/^--https=(\d+)$/.exec(args[2]) || [])[1], target = args[3];
  if (!port || !target) { process.stderr.write('usage error\n'); process.exit(2); }
  if (mode === 'disabled') {
    // 模擬 /usr/local/bin/tailscale 這支包裝腳本：真正印訊息、卡住不結束的是它起的子行程
    const kid = spawn(process.execPath, ['-e', `process.stdout.write('Serve is not enabled on your tailnet.\\nTo enable, visit:\\n\\n         https://login.tailscale.com/f/serve?node=nFAKEnodeCNTRL\\n\\n'); setInterval(() => {}, 1000);`], { stdio: 'inherit' });
    fs.appendFileSync(f('tailscale-hang.pids'), `${process.pid}\n${kid.pid}\n`);
    setInterval(() => {}, 1000);
  } else if (mode === 'fail') {
    process.stderr.write('error: something went wrong\n'); process.exit(1);
  } else {
    let name = 'fake.ts.net';
    try { name = JSON.parse(read('tailscale-status.json')).Self.DNSName.replace(/\.+$/, ''); } catch { /* */ }
    fs.writeFileSync(f('tailscale-serve.json'), JSON.stringify({ TCP: { [port]: { HTTPS: true } }, Web: { [`${name}:${port}`]: { Handlers: { '/': { Proxy: target } } } } }));
    process.stdout.write(`Available within your tailnet:\n\nhttps://${name}:${port}/\n|-- proxy ${target}\n\nServe started and running in the background.\n`);
  }
} else {
  process.stderr.write('fake tailscale: unsupported: ' + line + '\n'); process.exit(2);
}
