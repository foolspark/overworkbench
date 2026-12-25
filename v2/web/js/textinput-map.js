// textinput-map.js — 補 xterm 漏接的螢幕鍵盤字元（#51）的純邏輯：不碰 DOM、不 import 其他模組，node 測試直接 import（v2/test/textinput.test.js）。
// 事件接線在 tabs.js 的 wireInput。
//
// xterm 6.0.0 的 _inputEvent 只在「這一下鍵沒有 keydown」時才轉送 insertText（`!e.composed || !this._keyDownSeen`）。
// 推測（依 xterm 原始碼推得，尚待真機事件紀錄證實，見 #51 與 inputlog.js）：螢幕鍵盤按全形標點（，。？）時若先發 keydown
// （keyCode 不是 229、也小於 48，evaluateKeyboardEvent 算不出字元）、不發 keypress，接著才是 insertText，
// keydown 已經把 _keyDownSeen 設成 true，input 被丟掉，整個字不見。
// 半形標點與數字的 keyCode ≥ 48，keydown 就送出了；英文字母走 keypress；組字（keyCode 229）走 CompositionHelper 比對 textarea。
//
// 這裡補兩種情況，都是「同一下鍵（keydown 到 keyup）xterm 一個字都沒送，然後來了非組字的 insertText」：
// 1. keydown 不是 229：上面推測的全形標點。xterm 會處理的 input 都發生在沒有 keydown、或 keyup 之後，所以 input 一到就可以補。
// 2. keydown 是 229（或 key=Process）但沒在組字：iOS 開著注音鍵盤時連數字都是這樣（真機紀錄：keydown 229 → 3ms 後才 input → keyup，
//    中間沒有 onData）。xterm 在 keydown 排一個 setTimeout(0) 比對 textarea（CompositionHelper._handleAnyTextareaChanges），
//    iOS 的 input 比那個計時器晚到，比對時 textarea 還沒變，什麼都沒送；之後的 input 又因 _keyDownSeen 被 _inputEvent 丟掉。
//    input 早於計時器的瀏覽器（Android）xterm 會自己送。分不出是哪一種，所以在 input 之後再排一個 setTimeout(0)：
//    它一定晚於 xterm 在 keydown 排的那個，到時候這一下鍵還沒有 onData 才補。keyup 早於它也照補（閉包記著這一下鍵）。
// 組字中（isComposing、insertCompositionText）一律不補，交給 xterm 的組字路徑。
// send＝補送（tabs.js 接 feed）；setTimeout 可注入（測試用）。

export function createDropGuard({ send, setTimeout: st = setTimeout } = {}) {
  let key = null; // 目前這一下鍵：{ sent, ime }；null＝沒有按著鍵或在組字中
  let last = null; // 最近一下鍵（keyup 後仍留著）：xterm 的比對計時器可能在 keyup 之後才送出
  return {
    // 必須在 xterm 處理 keydown 之前呼叫（capture 掛在終端外層），否則 xterm 在 keydown 送出的字會被算到上一下鍵
    keydown(e) {
      key = e.isComposing ? null : { sent: false, ime: e.keyCode === 229 || e.key === 'Process' };
      last = key;
    },
    keyup() { key = null; },
    // xterm 每次 onData 都呼叫：這一下鍵已經有東西送出了
    data() { if (key) key.sent = true; else if (last) last.sent = true; },
    input(e) {
      const k = key;
      if (!k || k.sent) return;
      if (e.inputType !== 'insertText' || !e.data || e.isComposing) return;
      const d = e.data;
      if (!k.ime) { k.sent = true; send(d); return; }
      st(() => { if (!k.sent) { k.sent = true; send(d); } }, 0);
    },
  };
}
