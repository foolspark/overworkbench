// tabs/feed.js — 進 PTY 的輸入（貼上去重）與草稿追蹤（T-040 R8 從 tabs.js 拆出；門面 re-export feed）
import { wsSend } from '../api.js';
import { tabTui } from '../store.js';
import { stripBracket } from '../paste-map.js';
import { nextDraft } from '../tui-map.js';

// 所有進 PTY 的輸入都經過 feed。claude TUI 開 bracketed-paste：xterm 原生貼上帶 ESC[200~…ESC[201~，pasteInto 送原始字串，內容同位元組不同。
// 只對「來自剪貼簿」或「帶 bracketed 標記」的輸入做 800ms 去重。不可把一般多字元 onData 當貼上：
// 方向鍵是 escape 序列、IME 組字也是多字元，誤擋會吃掉連按方向鍵／連續組字的第二下。
export function feed(tab, d, fromPaste = false) {
  if (!tab || !tab.alive) return;
  const norm = stripBracket(d);
  if (norm && (fromPaste || d !== norm)) {
    const now = performance.now();
    if (norm === tab.lastPaste.key && now - tab.lastPaste.at < 800) { tab.lastPaste.at = now; return; }
    tab.lastPaste = { key: norm, at: now };
  }
  trackDraft(tab, d);
  wsSend({ t: 'in', id: tab.id, d });
}

// 粗估輸入框裡有沒有還沒送出的草稿，給 inject 決定要不要先送暫存鍵（claude 的 Ctrl+S）。寧可估「有」：
// 漏判＝草稿又黏著指令送出；誤判只多送一個 \x13，輸入框空且沒有暫存時 claude 不做事（實測）。
// 所以 Enter 不清旗標：選單用 Enter 確認、或送出時，claude 都可能把先前暫存的草稿放回輸入框。
// 判斷在 tui-map.js 的 nextDraft（查分頁 agent 的 tui.keys.stash／sendNow）
function trackDraft(tab, d) {
  const prev = tab.lastIn; tab.lastIn = d;
  tab.draft = nextDraft(tab.draft, prev, d, tabTui(tab));
}
