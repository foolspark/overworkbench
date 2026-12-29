// 全文與終端共用。保留原文和索引，搜尋、複製及終端的格子位置都不會改變。
export function chatLinks(text) {
  const links = [];
  for (const match of text.matchAll(/https?:\/\/[^\s<>"`「」『』【】（），。！？、；：]+/gi)) {
    let url = match[0].replace(/[.,;:!?'*~]+$/, '');
    // 保留網址內成對的括號，略過 Markdown 或句子外圍的括號。
    for (const [left, right] of [['(', ')'], ['[', ']']]) {
      let extra = url.split(right).length - url.split(left).length;
      while (extra-- > 0 && url.endsWith(right)) url = url.slice(0, -1);
    }
    if (!URL.canParse(url)) continue;
    const start = match.index;
    links.push({ url, start, end: start + url.length });
  }
  return links;
}

export function linkedText(text, anchor) {
  const parts = [];
  let offset = 0;
  for (const { url, start, end } of chatLinks(text)) {
    parts.push(text.slice(offset, start), anchor(url));
    offset = end;
  }
  parts.push(text.slice(offset));
  return parts;
}

export function terminalLinks(term, activate) {
  return {
    provideLinks(row, done) {
      const buffer = term.buffer.active;
      // xterm 行列從 1 起算，buffer 從 0 起算。只合併自動折行，限制超長輸出的掃描量。
      let first = row - 1;
      const limit = Math.ceil(8192 / term.cols);
      while (first > 0 && row - first <= limit && buffer.getLine(first)?.isWrapped) first--;
      let text = '';
      const positions = [];
      for (let y = first; y < row + limit; y++) {
        const line = buffer.getLine(y);
        if (!line || (y > first && !line.isWrapped)) break;
        for (let x = 0; x < term.cols; x++) {
          const cell = line.getCell(x);
          if (!cell.getWidth()) continue;
          const chars = cell.getChars() || ' ';
          // 正規表示式用 UTF-16 索引，中文寬字和組合字不能直接用字串長度算欄位。
          for (let i = 0; i < chars.length; i++) positions.push({ x: x + 1, y: y + 1, width: cell.getWidth() });
          text += chars;
        }
      }
      const links = [];
      for (const { url, start, end } of chatLinks(text)) {
        const a = positions[start], b = positions[end - 1];
        if (a.y > row || b.y < row) continue;
        links.push({ text: url, activate, range: {
          start: { x: a.x, y: a.y }, end: { x: b.x + b.width - 1, y: b.y },
        } });
      }
      done(links);
    },
  };
}
