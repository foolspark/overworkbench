// 假的 GET /api/oauth/usage（用量額度插件的測試與畫面自檢用；CC_QUOTA_URL 指向它，只聽 127.0.0.1，不打真的 api.anthropic.com）。
// require 後呼叫 start({ dir, port })；或直接執行：node fake-quota-api.cjs <port> <dir>（印出網址後常駐）。狀態都放在 dir：
//   api-calls.log      每次請求一行：<method> <path> <有沒有帶 Bearer＋beta 標頭>（不記 token 本身）
//   api-response.json  回應內容（不在＝{"limits":[]}）
//   api-status         HTTP 狀態碼（不在＝200）
//   api-mode           空＝照上面；hang＝不回應（等逾時）；echo＝把收到的 Authorization 標頭放進回應的 echo 欄位（測試遮 token 用）；
//                      redirect＝302 轉到 /elsewhere（App 不可以跟過去）
const http = require('http');
const fs = require('fs');
const path = require('path');

function start({ dir, port = 0 } = {}) {
  const read = (n) => { try { return fs.readFileSync(path.join(dir, n), 'utf8'); } catch { return null; } };
  const srv = http.createServer((req, res) => {
    const auth = String(req.headers.authorization || '');
    const ok = /^Bearer \S+$/.test(auth) && req.headers['anthropic-beta'] === 'oauth-2025-04-20';
    fs.appendFileSync(path.join(dir, 'api-calls.log'), `${req.method} ${req.url} ${ok ? 'auth' : 'noauth'}\n`);
    const mode = (read('api-mode') || '').trim();
    if (mode === 'hang') return;
    if (mode === 'redirect' && req.url !== '/elsewhere') { res.writeHead(302, { location: '/elsewhere' }); return res.end(); }
    const status = Number((read('api-status') || '200').trim()) || 200;
    let body = read('api-response.json') ?? '{"limits":[]}';
    if (mode === 'echo') { try { body = JSON.stringify({ ...JSON.parse(body), echo: auth }); } catch { /* */ } }
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(status === 200 ? body : '{"error":{"type":"error"}}');
  });
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${srv.address().port}/api/oauth/usage`, close: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(() => r()); }) })));
}
module.exports = { start };
if (require.main === module) {
  const [port, dir] = process.argv.slice(2);
  start({ port: Number(port) || 0, dir: dir || process.cwd() }).then((s) => console.log(s.url));
}
