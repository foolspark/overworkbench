// bench-echo.cjs — PTY 主機原型量測用的 node 回聲假腳本（tools/bench-ptyhost.mjs 在 PTY 裡跑它）。
// 啟動印一行 ECHO-READY pid=<自己的 pid>；之後每收到一塊輸入就原樣回一行「<輸入> pid=<自己的 pid>」，一直活著。
// 回聲帶 pid，量測腳本才能在伺服器重啟（領養）後驗證「還是同一個行程」，不必靠協定裡沒有的 pid。
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdout.write(`ECHO-READY pid=${process.pid}\r\n`);
process.stdin.on('data', (d) => {
  process.stdout.write(`${d.toString('utf8').replace(/[\r\n]/g, '')} pid=${process.pid}\r\n`);
});
process.on('SIGHUP', () => process.exit(0));
setInterval(() => {}, 1 << 30);
