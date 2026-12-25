// 多個前端共用一個終端時「誰的版面決定 PTY 尺寸」（#49）：純邏輯，不碰 WS 與 PTY，伺服器（server/index.js）是唯一的仲裁者。
// 規則：尺寸以最近操作的前端為準（owner）。owner 只因使用者操作（輸入、點終端、按「改用這個裝置的寬度」）換人，
// 不因版面變化、重連、replay 換人。只有一個前端時它就是 owner，行為與沒有這套規則時相同。
// 狀態 s：{ members: [{ id, view }], owner: id|null, vacated: view|null }
//   id＝一條 WS 連線；view＝前端那一頁的識別（sessionStorage，Ctrl+R 與斷線重連後不變），只用來認「同一頁換了一條連線」。
//   vacated＝owner 剛離開、還在寬限期內：同一頁接回來就還給它；寬限期過了（settle）才讓剩下唯一的前端自動接手，
//   否則 owner 那一頁按 Ctrl+R 的瞬間，另一個裝置會被升成 owner、把 PTY 改成自己的尺寸，接著又被搶回去。

export const OWNER_GRACE_MS = 4000;

export const createShare = () => ({ members: [], owner: null, vacated: null });
const has = (s, id) => s.members.some((m) => m.id === id);

// 接上終端。回傳 owner 有沒有變。
export function join(s, id, view = '') {
  if (has(s, id)) return false;
  const before = s.owner;
  s.members.push({ id, view });
  if (s.members.length === 1) { s.owner = id; s.vacated = null; }       // 唯一的前端
  else if (s.owner == null && view && s.vacated === view) { s.owner = id; s.vacated = null; } // owner 那一頁重連回來
  return s.owner !== before;
}

// 離開（斷線、detach）。回傳 { changed, grace }：grace＝owner 走了，呼叫端要在 OWNER_GRACE_MS 後呼叫 settle()。
export function leave(s, id) {
  const m = s.members.find((x) => x.id === id);
  if (!m) return { changed: false, grace: false };
  s.members = s.members.filter((x) => x.id !== id);
  if (s.owner === id) {
    s.owner = null; s.vacated = m.view || null;
    if (!s.members.length) { s.vacated = null; return { changed: true, grace: false }; }
    // 同一頁的新連線比舊連線的 close 先到（Ctrl+R）：直接交給它。接上當下不給，免得複製出來的分頁一接上就搶走
    const same = m.view && s.members.find((x) => x.view === m.view);
    if (same) { s.owner = same.id; s.vacated = null; return { changed: true, grace: false }; }
    return { changed: true, grace: true };
  }
  // 走的不是 owner：沒有 owner、也不在寬限期，而且只剩一個 → 它接手
  if (s.owner == null && s.vacated == null && s.members.length === 1) s.owner = s.members[0].id;
  return { changed: true, grace: false };
}

// 寬限期結束：owner 沒回來，只剩一個前端就由它接手；還有兩個以上就等下一個操作的人。回傳 owner 有沒有變。
export function settle(s) {
  s.vacated = null;
  if (s.owner == null && s.members.length === 1) { s.owner = s.members[0].id; return true; }
  return false;
}

// 使用者在這個前端操作：接手。回傳 owner 有沒有變。
export function claim(s, id) {
  if (!has(s, id) || s.owner === id) return false;
  s.owner = id; s.vacated = null;
  return true;
}

export const mayResize = (s, id) => s.owner === id;
// 給某個前端看的狀態：owner＝PTY 照你的版面；shared＝還有別的前端接著同一個終端
export const viewFor = (s, id) => ({ owner: s.owner === id, shared: s.members.length > 1 });

// 這筆輸入算不算「使用者操作」。xterm 會自己回覆終端的查詢，這些也走同一條輸入路徑，不可以當成操作：
// 焦點回報（程式呼叫 term.focus() 就會送，一接上就會發生）、游標位置／裝置屬性／模式／視窗尺寸的回覆、OSC／DCS 回覆、
// 滑鼠回報（滑過就會送；點終端另有明確的 claim）。拿不準的當「不算」：漏判只是少接手一次，誤判會讓兩個裝置互搶尺寸。
const REPLIES = [
  /\x1b\[[IO]/g,                       // 焦點
  /\x1b\[\??[0-9;]*[Rn]/g,             // CPR、DSR
  /\x1b\[[?>=][0-9;]*c/g,              // DA1／DA2／DA3
  /\x1b\[\??[0-9;]*\$y/g,              // DECRPM
  /\x1b\[[0-9;]*t/g,                   // 視窗尺寸回報
  /\x1b\[<[0-9;]*[Mm]/g,               // 滑鼠（SGR）
  /\x1b\[M[\s\S]{3}/g,                 // 滑鼠（X10）
  /\x1b\][\s\S]*?(?:\x07|\x1b\\)/g,    // OSC 回覆
  /\x1b[P_^][\s\S]*?\x1b\\/g,          // DCS／APC／PM 回覆
];
export function isUserInput(d) {
  let s = String(d || '');
  if (!s) return false;
  for (const re of REPLIES) s = s.replace(re, '');
  return s.length > 0;
}
