// md.js — 輕量 Markdown → HTML 渲染器（零依賴）
// 一律先 escape HTML 再做行內語法，避免文件內容當成標籤注入。
(function () {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // 連結／圖片只放行 http(s) 與相對路徑：頁面持有 API token，不能讓文件裡的 javascript: 連結被點到
  const safeUrl = (u) => (/^(https?:|#|\.{0,2}\/|[\w%-]+\.(md|png|jpe?g|gif|svg)$)/i.test(u) && !/^\s*javascript:/i.test(u) ? u : '#');
  // 行內語法（輸入必須已 escape 過）
  function inline(s) {
    return s
      .replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`)
      .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, a, u) => (/^https?:/i.test(u) ? `<img alt="${a}" src="${u}">` : `[${a}]`))
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) => `<a href="${safeUrl(u)}" target="_blank" rel="noreferrer">${t}</a>`)
      .replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/~~([^~]+)~~/g, '<del>$1</del>');
  }

  const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
  const cells = (l) => l.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());

  function render(src) {
    let text = String(src || '').replace(/\r\n/g, '\n');
    const out = [];

    const fm = text.match(/^---\n([\s\S]*?)\n---\n?/);
    if (fm) {
      text = text.slice(fm[0].length);
      const rows = fm[1].split('\n').filter((l) => l.trim()).map((l) => {
        const i = l.indexOf(':');
        return i > 0 ? `<div class="md-fm-row"><span class="md-fm-k">${esc(l.slice(0, i).trim())}</span><span class="md-fm-v">${esc(l.slice(i + 1).trim())}</span></div>` : '';
      }).join('');
      if (rows) out.push(`<div class="md-fm">${rows}</div>`);
    }

    const lines = text.split('\n');
    let i = 0;
    let listType = null; // 'ul' | 'ol'

    const closeList = () => { if (listType) { out.push(`</${listType}>`); listType = null; } };

    while (i < lines.length) {
      const ln = lines[i];

      const fence = ln.match(/^\s*```(\w*)\s*$/);
      if (fence) {
        closeList();
        const lang = fence[1] || '';
        const buf = [];
        i++;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
        i++;
        out.push(`<pre class="md-code"${lang ? ` data-lang="${esc(lang)}"` : ''}><code>${esc(buf.join('\n'))}</code></pre>`);
        continue;
      }

      if (ln.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        closeList();
        const head = cells(ln);
        i += 2;
        const body = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) { body.push(cells(lines[i])); i++; }
        const th = head.map((c) => `<th>${inline(esc(c))}</th>`).join('');
        const tb = body.map((r) => `<tr>${r.map((c) => `<td>${inline(esc(c))}</td>`).join('')}</tr>`).join('');
        out.push(`<table class="md-table"><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table>`);
        continue;
      }

      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(ln)) { closeList(); out.push('<hr>'); i++; continue; }

      const h = ln.match(/^(#{1,6})\s+(.*)$/);
      if (h) { closeList(); const lv = h[1].length; out.push(`<h${lv} class="md-h${lv}">${inline(esc(h[2]))}</h${lv}>`); i++; continue; }

      if (/^\s*>\s?/.test(ln)) {
        closeList();
        const buf = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
        out.push(`<blockquote class="md-quote">${inline(esc(buf.join(' ')))}</blockquote>`);
        continue;
      }

      const ul = ln.match(/^\s*[-*+]\s+(.*)$/);
      const ol = ln.match(/^\s*\d+[.)]\s+(.*)$/);
      if (ul || ol) {
        const want = ul ? 'ul' : 'ol';
        if (listType !== want) { closeList(); out.push(`<${want} class="md-list">`); listType = want; }
        let item = (ul ? ul[1] : ol[1]);
        const task = item.match(/^\[([ xX])\]\s+(.*)$/);
        if (task) item = `<input type="checkbox" disabled${/[xX]/.test(task[1]) ? ' checked' : ''}> ${task[2]}`;
        out.push(`<li>${inline(task ? item : esc(item))}</li>`);
        i++; continue;
      }

      if (!ln.trim()) { closeList(); i++; continue; }

      closeList();
      const buf = [];
      while (i < lines.length && lines[i].trim() && !/^\s*(#{1,6}\s|>|```|[-*+]\s|\d+[.)]\s)/.test(lines[i]) && !/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
      if (buf.length) out.push(`<p>${inline(esc(buf.join(' ')))}</p>`);
      else i++;
    }
    closeList();
    return out.join('\n');
  }

  window.renderMarkdown = render;
})();
