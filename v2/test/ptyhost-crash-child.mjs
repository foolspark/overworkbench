// T-035 S6 測試用子行程：主機模式的伺服器（假 PTY 主機），開一個終端後回報 READY，等 stdin 的指令。
// 環境（CC_HOME、CC_PTY_HOST、CC_PTYHOST_PTY_MODULE、CC_PTYHOST_FAKE_DIR）由父測試設；這裡再保險設三個不碰真世界的旗標。
// stdin 收到 "exit" → process.exit(1)（驗 exit 掛鉤只放手）。父測試也可能直接 SIGKILL。
import WebSocket from 'ws';

process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_SHELL_PATH = '1';
const { start } = await import('../server/index.js');
const srv = await start({ port: 0 });
const port = new URL(srv.url).port;
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.t === 'hello') ws.send(JSON.stringify({ t: 'start', kind: 'shell', cwd: 'home', ref: 'n1' }));
  if (m.t === 'started' || m.t === 'term') console.log('READY');
});
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { if (String(d).includes('exit')) process.exit(1); });
