// 關閉 App 前的確認（#68）：本機有進行中的對話時，結束 App／關最後一個視窗前先問。
// 純邏輯（不碰 Electron），electron/main.js 接到 before-quit／視窗 close 上；測試直接載入。
import fs from 'node:fs';
import path from 'node:path';

export { BUSY_WITHIN_MS } from './pty.js';

// 要不要跳確認。busy：進行中的本機終端；settings.confirmQuitBusy === false＝使用者勾過「不再提醒」；
// relaunchLock：tools/relaunch.mjs 正在重新打包並重開（使用者已同意）；bootTest：CC_BOOT_TEST 自檢一律不跳
export function shouldConfirmQuit({ busy, settings, relaunchLock = false, bootTest = false } = {}) {
  if (bootTest || relaunchLock) return false;
  if (settings && settings.confirmQuitBusy === false) return false;
  return Array.isArray(busy) && busy.length > 0;
}

// tools/relaunch.mjs 的鎖檔存在、裡面的 pid 還活著 → 正在重開。
// read(file) 回傳內容（讀不到拋錯）、alive(pid) 回傳布林；測試注入假的
export function relaunchRunning(file, { read = (f) => fs.readFileSync(f, 'utf8'), alive = pidAlive } = {}) {
  let pid;
  try { pid = Number(String(read(file)).trim()); } catch { return false; }
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { return !!alive(pid); } catch { return false; }
}
// process.kill(pid, 0)：不存在拋 ESRCH；EPERM＝行程在、只是沒權限送訊號，算活著
export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; }
}

const MAX_LIST = 8;
const nameOf = (t) => (t.title && String(t.title).trim()) || (t.cwd ? path.basename(t.cwd) : '') || '（未命名對話）';

// 對話框內容（dialog.showMessageBox 的選項）。kind：'quit'＝結束 App（claude 會被收掉）；
// 'close-last'＝macOS 關最後一個視窗（App 留在 Dock、claude 繼續跑，所以不說「中斷」）。按鈕 0＝確認、1＝取消
export function quitDialog(busy, { kind = 'quit' } = {}) {
  const list = busy.slice(0, MAX_LIST).map((t) => '・' + nameOf(t));
  if (busy.length > MAX_LIST) list.push(`・…另外 ${busy.length - MAX_LIST} 個`);
  const n = busy.length;
  const closeLast = kind === 'close-last';
  return {
    type: 'warning',
    buttons: [closeLast ? '仍要關閉視窗' : '仍要關閉', '取消'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: '確認關閉',
    message: closeLast ? `有 ${n} 個對話正在進行中，要關閉最後一個視窗嗎？` : `有 ${n} 個對話正在進行中，要關閉 App 嗎？`,
    detail: list.join('\n') + '\n\n' + (closeLast
      ? 'App 會留在 Dock，這些對話的 claude 會繼續執行；點 Dock 圖示重開視窗即可接回。之後結束 App 時才會中斷。'
      : '關閉後這些對話正在進行的工作會中斷（之後可從側欄開回對話接續）。'),
    checkboxLabel: '不再提醒',
    checkboxChecked: false,
  };
}

// 關掉額外視窗（#135）：沒有對話 id 的終端（Terminal 分頁、還沒綁定存檔的 codex）關了視窗就沒有任何入口找得回來，跟著視窗結束；
// 有對話 id 的照舊只關分頁（側欄再開會接回同一個終端）。ids＝這個視窗回報的終端 id，terms＝伺服器上的終端（termInfo）
export function bareTerms(ids, terms) {
  const mine = new Set(Array.isArray(ids) ? ids : []);
  const bare = (terms || []).filter((t) => t && mine.has(t.id) && !t.sessionId);
  return { alive: bare.filter((t) => t.alive), dead: bare.filter((t) => !t.alive) };
}
const bareName = (t) => (t.kind === 'shell' ? `Terminal · ${t.cwd ? path.basename(t.cwd) : '~'}` : nameOf(t));
// 還有在執行的才問。按鈕 0＝關閉並結束、1＝取消（預設）。每次都問，沒有「不再提醒」
export function closeWindowDialog(alive) {
  const list = alive.slice(0, MAX_LIST).map((t) => '・' + bareName(t));
  if (alive.length > MAX_LIST) list.push(`・…另外 ${alive.length - MAX_LIST} 個`);
  return {
    type: 'warning',
    buttons: ['關閉並結束', '取消'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: '確認關閉視窗',
    message: `這個視窗有 ${alive.length} 個分頁還在執行，關閉視窗會結束它們。`,
    detail: list.join('\n') + '\n\n這些分頁沒有對話紀錄（Terminal、還沒送出第一句的新對話），關閉後無法從側欄找回。要保留的話，先把它拖回另一個視窗。',
  };
}
