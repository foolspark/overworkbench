// 伺服器端的終端狀態鏡像（#152）：每個 PTY 一份 headless xterm，接上／重連時重播「序列化後的狀態」而不是原始輸出的尾段。
// 原始尾段會被重畫擠掉舊內容、切在序列中間、照錯的欄寬重播，也會丟掉開頭設的滑鼠／alternate screen 模式。
import headless from '@xterm/headless';
import serialize from '@xterm/addon-serialize';

const { Terminal } = headless;
const { SerializeAddon } = serialize;

export const MIRROR_SCROLLBACK = 5000; // 與前端 termScrollback 的預設相同；行數上限，記憶體隨實際用到的行數長

/**
 * 建一份鏡像。write／resize 依序排進 xterm 的解析佇列；snapshot() 同步回傳「已解析的狀態＋還沒解析的原始輸出」，
 * 所以任何時刻接上的前端都不會漏掉已經廣播給別人的輸出。
 * @param {{ cols: number, rows: number, scrollback?: number }} o
 */
export function createMirror({ cols, rows, scrollback = MIRROR_SCROLLBACK }) {
  const term = new Terminal({ cols, rows, scrollback, allowProposedApi: true });
  const ser = new SerializeAddon();
  term.loadAddon(ser);
  // serialize 外掛只還原追蹤模式，不還原滑鼠編碼與游標隱藏：少了 SGR 編碼，claude（tui:fullscreen）收不懂滾輪回報
  let mouseEnc = 0, cursorHidden = false;
  const decset = (on) => (params) => {
    for (const p of params) {
      if (p === 1006 || p === 1016) mouseEnc = on ? p : (mouseEnc === p ? 0 : mouseEnc);
      else if (p === 25) cursorHidden = !on;
    }
    return false; // 交回 xterm 照常處理
  };
  term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, decset(true));
  term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, decset(false));

  let pending = []; // 已排進佇列、還沒解析完的原始輸出（依序）
  let disposed = false;
  return {
    write(d) {
      if (disposed || !d) return;
      pending.push(d);
      term.write(d, () => { pending.shift(); });
    },
    // 排在之前的輸出解析完才改尺寸：那些輸出是在舊尺寸下產生的
    resize(c, r) {
      if (disposed || !(c > 0 && r > 0)) return;
      term.write('', () => { if (!disposed) term.resize(c, r); });
    },
    snapshot() {
      if (disposed) return pending.join('');
      let s = ser.serialize({ scrollback });
      if (mouseEnc) s += `\x1b[?${mouseEnc}h`;
      if (cursorHidden) s += '\x1b[?25l';
      return s + pending.join('');
    },
    dispose() { if (!disposed) { disposed = true; pending = []; term.dispose(); } },
  };
}
