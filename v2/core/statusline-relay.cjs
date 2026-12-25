// v2/core/statusline-relay.cjs — App 開的 claude 用這支當 statusline（經 --settings 掛上，見 core/ctxwin.js）：
// 1) 把 claude 回報的 context 上限（context_window.context_window_size）記到 <dir>/<session_id>.json 給 App 讀
// 2) 使用者原本有 statusline 就把同一份輸入轉交、原樣輸出；沒有就不輸出（畫面跟沒開 statusline 一樣）
// argv：<dir> [原本 command 的 base64]。claude 在 Windows 用 Git Bash 跑 statusline，轉交時沿用 $SHELL，~ 等語法照常。
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const [dir, b64] = process.argv.slice(2);
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; }).on('end', () => {
  try {
    const j = JSON.parse(input);
    const id = j.session_id, size = j.context_window && j.context_window.context_window_size;
    if (dir && typeof id === 'string' && /^[\w-]+$/.test(id) && size > 0) {
      const f = path.join(dir, id + '.json');
      const rec = JSON.stringify({ size, model: (j.model && j.model.id) || '' });
      let old = ''; try { old = fs.readFileSync(f, 'utf8'); } catch { /* 第一次 */ }
      if (old !== rec) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(f, rec); }
    }
  } catch { /* 記錄失敗不影響 statusline */ }
  const cmd = b64 ? Buffer.from(b64, 'base64').toString('utf8') : '';
  if (!cmd) return;
  try {
    process.stdout.write(execSync(cmd, { input, shell: process.env.SHELL || undefined, timeout: 5000, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }));
  } catch (e) { if (e.stdout) process.stdout.write(e.stdout); }
});
