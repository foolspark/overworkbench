// longpress-map.js — 觸控長按的判定（#48），純邏輯、不碰 DOM（node 測試直接載入）；事件怎麼接在 longpress.js。
// 手指按住不動滿 LONG_PRESS_MS 就觸發一次；位移超過 LONG_PRESS_SLOP、第二指按下、被取消（瀏覽器接手捲動／原生拖曳）都作廢。
// 只認 pointerType 'touch'：滑鼠完全走原本的 contextmenu。
// 與 contextmenu 去重：Android Chrome 長按本來就會發 contextmenu，可能比計時器早到或晚到，同一次按壓只開一次選單。

export const LONG_PRESS_MS = 500;
export const LONG_PRESS_SLOP = 10; // px
export const LONG_PRESS_GRACE = 700; // 放開後這段時間內的 click／contextmenu 仍算同一次長按的餘波
export const MENU_GAP = 4; // px：觸控開的選單貼在元素下緣這麼遠

/**
 * 觸控長按開選單的位置：貼在元素下緣，不開在手指底下（手指放開時補發的 mousedown／click 才不會落在選單的角或項目上）。
 * @param {{x:number, y:number}} p  按下的位置
 * @param {{bottom:number, height:number} | null} rect  元素的外框；元素已被重畫換掉（不在文件裡）時給 null
 * @returns {{x:number, y:number}}
 */
export function menuAnchor(p, rect) {
  if (rect && rect.height > 0) return { x: p.x, y: Math.max(p.y, rect.bottom) + MENU_GAP };
  return { x: p.x, y: p.y + 24 + MENU_GAP }; // 量不到：至少往下偏過手指
}

/**
 * @param {object} o
 * @param {(p: {x:number, y:number}) => void} o.fire  長按成立時呼叫，帶按下的位置
 * @returns {{ down, move, up, cancel, reset, contextmenu, handled }}
 *   down({id,type,x,y}) → 有沒有開始計時；move({id,x,y})；up({id}) → 這次按壓是不是已經處理過（要擋掉隨後的 click）；
 *   cancel()；contextmenu() → true＝這次長按已經開過選單，吞掉這個事件；handled() → 現在來的 click 是不是長按的餘波
 */
export function createLongPress({ fire, setTimeout: st = setTimeout, clearTimeout: ct = clearTimeout, now = Date.now, delay = LONG_PRESS_MS, slop = LONG_PRESS_SLOP }) {
  let press = null;   // 進行中的按壓 { id, x, y, timer, done }；done＝選單已經開過（計時器到點，或 contextmenu 先到）
  let doneAt = -Infinity; // 上一次「處理過的按壓」放開的時間
  const drop = () => { if (press) { ct(press.timer); press = null; } };
  return {
    down({ id, type, x, y }) {
      if (press && press.id !== id && !press.done) { drop(); return false; } // 第二指：作廢，放開它也不復活
      drop(); doneAt = -Infinity;
      if (type !== 'touch') return false;
      const p = { id, x, y, done: false, timer: 0 };
      p.timer = st(() => { if (press !== p) return; p.done = true; fire({ x, y }); }, delay);
      press = p;
      return true;
    },
    move({ id, x, y }) {
      if (press && press.id === id && !press.done && Math.hypot(x - press.x, y - press.y) > slop) drop();
    },
    up({ id }) {
      if (!press || press.id !== id) return false;
      const done = press.done; drop();
      if (done) doneAt = now();
      return done;
    },
    cancel() { const done = !!press?.done; drop(); if (done) doneAt = now(); },
    reset() { drop(); doneAt = -Infinity; },
    contextmenu() {
      if (press?.done) return true;
      if (press) { ct(press.timer); press.done = true; return false; } // 比計時器早到：交給它開，計時器作廢
      return now() - doneAt < LONG_PRESS_GRACE;
    },
    handled: () => !!press?.done || now() - doneAt < LONG_PRESS_GRACE,
  };
}
