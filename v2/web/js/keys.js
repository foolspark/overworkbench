// keys.js — App 快捷鍵。刻意避開 claude TUI 會用到的組合（Ctrl+B 背景執行、Ctrl+T 待辦、Ctrl+W 刪字、Esc 中斷…）。
const MAP = [
  { k: 'k', ctrl: true, cmd: 'palette' },
  { k: 'n', ctrl: true, shift: true, cmd: 'new' },
  { k: 'w', ctrl: true, shift: true, cmd: 'close-tab' },
  { k: 'tab', ctrl: true, cmd: 'next-tab' },
  { k: 'tab', ctrl: true, shift: true, cmd: 'prev-tab' },
  { k: 'b', ctrl: true, shift: true, cmd: 'toggle-side' },
  { k: 'i', ctrl: true, shift: true, cmd: 'toggle-insp' },
  { k: 'l', ctrl: true, shift: true, cmd: 'kb' },
];
const match = (e) => MAP.find((m) => e.key.toLowerCase() === m.k && !!m.ctrl === (e.ctrlKey || e.metaKey) && !!m.shift === e.shiftKey && !e.altKey);
export const isAppShortcut = (e) => !!match(e);
export function wireKeys(run) {
  window.addEventListener('keydown', (e) => {
    const m = match(e); if (!m) return;
    e.preventDefault(); e.stopPropagation(); run(m.cmd);
  }, true);
}
