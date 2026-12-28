// T-035 S13：真 PTY 測試共用的 skip 判斷（D23）。回 false＝可跑；回字串＝skip 原因（寫明 conpty／node-pty 不可用）。
export function realPtySkip(platform, spawnFn) {
  if (platform === 'win32') return 'Windows 的 conpty 起不來 node 腳本（真 node-pty 不跑，待 CI 的非 Windows 平台驗）';
  if (!spawnFn) return 'node-pty 不可用（載入失敗）';
  return false;
}
