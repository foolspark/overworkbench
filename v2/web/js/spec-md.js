// public/md.js — 只為了預覽 spec 的極簡 Markdown 轉 HTML（標題、引言、清單、表格、程式碼區塊、粗體、行內程式碼）。
// 先整段跳脫 HTML，所以不會執行任何內容。
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inline = (s) => esc(s)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
// 表格列切格子：\\ 還原成 \、\| 還原成 |（對應 render.js 的 cell 跳脫），其餘未跳脫的 | 是分隔
const cells = (row) => {
  const s = row.trim().replace(/^\|/, '');
  const out = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && (s[i + 1] === '\\' || s[i + 1] === '|')) { cur += s[++i]; continue; }
    if (ch === '|') { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
};

export function mdToHtml(src) {
  const lines = String(src || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) {
      const buf = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++; out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`); continue;
    }
    const h = l.match(/^(#{1,4})\s+(.*)$/);
    if (h) { out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); i++; continue; }
    if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
      const head = cells(l); i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    if (/^>\s?/.test(l)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      out.push(`<blockquote>${buf.map(inline).join('<br>')}</blockquote>`); continue;
    }
    if (/^\s*[-*]\s+/.test(l)) {
      // 依縮排做巢狀清單；縮排的「> 」行當作上一項的引言
      let html = '', depth = -1;
      const stack = [];
      while (i < lines.length && (/^\s*[-*]\s+/.test(lines[i]) || /^\s+>\s?/.test(lines[i]))) {
        const cur = lines[i];
        if (/^\s+>\s?/.test(cur)) {
          const buf = [];
          while (i < lines.length && /^\s+>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^\s+>\s?/, ''));
          html += `<blockquote>${buf.map(inline).join('<br>')}</blockquote>`; continue;
        }
        const ind = Math.floor(cur.match(/^\s*/)[0].length / 2);
        const text = cur.replace(/^\s*[-*]\s+/, '');
        if (ind > depth) { html += '<ul>'; stack.push(ind); depth = ind; }
        else { html += '</li>'; while (stack.length > 1 && ind < depth) { html += '</ul></li>'; stack.pop(); depth = stack[stack.length - 1]; } }
        html += `<li>${inline(text)}`; i++;
      }
      html += '</li>'; while (stack.length > 1) { html += '</ul></li>'; stack.pop(); } html += '</ul>';
      out.push(html); continue;
    }
    if (!l.trim()) { i++; continue; }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|>|\s*[-*]\s+|\s*\|)/.test(lines[i])) buf.push(lines[i++]);
    if (!buf.length) buf.push(lines[i++]);
    // 行首 \# 是 renderSpec 為了不變成標題而跳脫的，顯示時還原成 #
    out.push(`<p>${buf.map((x) => inline(x.replace(/^\\#/, '#'))).join('<br>')}</p>`);
  }
  return out.join('\n');
}
