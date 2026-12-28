#!/usr/bin/env node
// cc → Electron 桌面視窗；cc web → 瀏覽器（埠 4848）。加 --dev：前端存檔自動重載。
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const cmd = (process.argv[2] || '').toLowerCase();
const dev = process.argv.includes('--dev');

async function launchElectron() {
  const electronPath = (await import('electron')).default;
  const env = { ...process.env };
  if (dev) env.CC_DEV = '1';
  const args = [path.join(root, 'electron', 'main.js')];
  if (dev) {
    const child = spawn(electronPath, args, { stdio: 'inherit', env });
    child.on('exit', (code) => process.exit(code ?? 0));
    return;
  }
  // 脫離終端機：關掉 terminal 不會連帶殺掉工作台
  const child = spawn(electronPath, args, { stdio: 'ignore', env, detached: true });
  child.unref();
  console.log('Overworkbench 已啟動（可關閉此終端機）。');
}

if (cmd === 'web' && process.argv.includes('--restart')) {
  // 只重啟伺服器：PTY 主機與終端留著（T-035 R11）。失敗 exit(1)；成功不 exit，掛和 cc web 相同的收尾處理
  if (dev) process.env.CC_DEV = '1';
  const { start } = await import(pathToFileURL(path.join(root, 'v2', 'server', 'index.js')).href);
  const { restartWeb } = await import(pathToFileURL(path.join(root, 'v2', 'ptyhost', 'restart.js')).href);
  let server = null;
  const code = await restartWeb({ start, onServer: (s) => { server = s; } });
  if (code === 1) process.exit(1);
  let closing = false;
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => {
    if (closing) process.exit(1);
    closing = true;
    Promise.race([Promise.resolve().then(() => server.shutdown()).catch(() => {}), new Promise((r) => setTimeout(r, 12000))]).finally(() => process.exit(0));
  });
} else if (cmd === 'web') {
  if (dev) process.env.CC_DEV = '1';
  const { start } = await import(pathToFileURL(path.join(root, 'v2', 'server', 'index.js')).href);
  const { url, shutdown } = await start({ open: true });
  // Ctrl+C／被要求結束：先等伺服器收尾（遠端存取開著時要收掉 tailscale serve），最多等 12 秒
  let closing = false;
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => {
    if (closing) process.exit(1); // 收尾中再按一次：不等了，直接結束
    closing = true;
    Promise.race([Promise.resolve().then(shutdown).catch(() => {}), new Promise((r) => setTimeout(r, 12000))]).finally(() => process.exit(0));
  });
  console.log(`\n  Overworkbench 已啟動：${url}${dev ? '（dev：存檔自動重載）' : ''}\n  (Ctrl+C 結束)\n`);
} else if (cmd === '' || cmd === 'electron') {
  await launchElectron();
} else if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
  console.log(`cc — Overworkbench

用法:
  cc              啟動 Electron 桌面視窗（預設）
  cc electron     同上
  cc web          啟動瀏覽器版
  cc web --restart  只重啟 cc web 的伺服器（PTY 主機與終端留著）
  --dev           前端存檔自動重載`);
} else {
  console.log(`未知指令：${cmd}\n用「cc help」看用法。`);
  process.exit(1);
}
