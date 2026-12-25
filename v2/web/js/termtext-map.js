// termtext-map.js — 終端「選取文字」檢視（#59）的純邏輯：不碰 DOM、不 import 其他模組，node 測試直接 import（v2/test/termtext.test.js）。
// 畫面與事件在 termtext.js。

// buf＝xterm 的 term.buffer.active（type／viewportY／length／getLine(i) → { isWrapped, length, translateToString(trim), getCell(x) }）。
// 回傳 { lines, text, top }：lines＝邏輯行（軟換行〔續列 isWrapped〕接回同一行、每行去掉尾端空白、尾端的空白行去掉），text＝lines 以 \n 接起；
// top＝viewport 頂端那一列落在第幾個邏輯行（0 起算），檢視開啟時捲到這裡，跟終端當下看到的位置一致。
// 續列之前的那一列要用不去尾端空白的版本，接縫處原本的空白才不會被吃掉（全形字換列留下的空格子除外）。alternate screen 沒有回看緩衝，取到的就是目前畫面。
export function bufferText(buf) {
  if (!buf || !(buf.length > 0)) return { lines: [], text: '', top: 0 };
  const lines = [];
  let top = 0;
  const vp = Number.isFinite(buf.viewportY) ? buf.viewportY : 0;
  let line = buf.getLine(0);
  for (let i = 0; i < buf.length; i++) {
    const next = i + 1 < buf.length ? buf.getLine(i + 1) : undefined;
    let s = line ? line.translateToString(!next?.isWrapped) : '';
    // 全形字在列尾放不下會整個移到下一列，留下的空格子 translateToString 畫成空白：最後一格沒有字（getChars() 是 ''）
    // 而且下一列第一格是寬字元才算（擦掉的格子 getChars() 也是 ''，那種是真的間隔，要留）
    if (next?.isWrapped && s.endsWith(' ') && line?.getCell?.(line.length - 1)?.getChars() === '' && next.getCell?.(0)?.getWidth() === 2) s = s.slice(0, -1);
    if (line?.isWrapped && lines.length) lines[lines.length - 1] += s; else lines.push(s);
    if (i === vp) top = lines.length - 1;
    line = next;
  }
  for (let i = 0; i < lines.length; i++) lines[i] = lines[i].replace(/\s+$/, '');
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return { lines, text: lines.join('\n'), top: Math.max(0, Math.min(top, lines.length - 1)) };
}
