// claude plugin details <name> 的文字輸出解析（T-011 R11；這個指令沒有 --json）。純函式，認不得的格式一律回 { parsed:false, raw }，不拋錯。
// 形狀（claude 2.1.294 實測，fixture 在 v2/test/fixtures/plugin-details-*.txt）：
//   <name> <version>
//     Description: …
//     Source: <id>
//   Component inventory
//     Skills (27)  a, b, c
//     Hooks (2)  SessionStart, Stop  (harness-only — no model context cost)
//     Agents (0)／MCP servers (0)／LSP servers (0)
//   Projected token cost
//     Always-on:   ~1,169 tok   added to every session
//   Per-component (rounded)
//     component   always-on  on-invoke
//     ask-matt          ~30      ~3.1k
// token 數（D10）：'~1,169'、'~3.1k'、'< 20'（lt）→ { text, value[, lt] }

const KINDS = { Skills: 'skills', Agents: 'agents', Hooks: 'hooks', 'MCP servers': 'mcp', 'LSP servers': 'lsp' };
const TOK = String.raw`(?:<\s*[\d.,]+k?|~?[\d.,]+k?)`;
const ROW_RE = new RegExp(String.raw`^\s+(\S+)\s+(${TOK})\s+(${TOK})\s*$`);

/** '~3.1k' → { text:'~3.1k', value:3100 }；'< 20' → { text:'< 20', value:20, lt:true } */
export function parseTok(text) {
  const t = String(text).trim();
  const lt = t.startsWith('<');
  const m = /([\d.,]+)(k?)$/.exec(t.replace(/[~<\s]/g, ''));
  if (!m) return null;
  const value = Math.round(parseFloat(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1));
  return Number.isFinite(value) ? { text: t, value, ...(lt ? { lt: true } : {}) } : null;
}

export function parseDetails(raw) {
  const text = String(raw ?? '');
  try {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const head = /^(\S+)(?:\s+(\S+))?\s*$/.exec(lines[0] || '');
    const inv = lines.findIndex((l) => l.trim() === 'Component inventory');
    if (!head || inv < 0) return { parsed: false, raw };
    const field = (k) => { const l = lines.find((x) => x.trim().startsWith(k + ':')); return l ? l.trim().slice(k.length + 1).trim() : ''; };
    const components = Object.fromEntries(Object.values(KINDS).map((k) => [k, { count: 0, items: [] }]));
    let seen = 0;
    for (let i = inv + 1; i < lines.length && lines[i].trim(); i++) {
      const m = /^\s+(Skills|Agents|Hooks|MCP servers|LSP servers)\s+\((\d+)\)\s*(.*)$/.exec(lines[i]);
      if (!m) continue;
      seen++;
      const rest = m[3].replace(/\s{2,}\(.*\)\s*$/, '').trim(); // 拿掉尾端的說明（例：(harness-only — no model context cost)）
      components[KINDS[m[1]]] = { count: Number(m[2]), items: rest ? rest.split(/,\s*/).filter(Boolean) : [] };
    }
    if (!seen) return { parsed: false, raw };
    const ao = lines.map((l) => /^\s+Always-on:\s+(.+?)\s+tok\b/.exec(l)).find(Boolean);
    const perComponent = [];
    const ph = lines.findIndex((l) => /\balways-on\b/.test(l) && /\bon-invoke\b/.test(l));
    if (ph >= 0) for (let i = ph + 1; i < lines.length && lines[i].trim(); i++) {
      const m = ROW_RE.exec(lines[i]);
      if (m) perComponent.push({ name: m[1], alwaysOn: parseTok(m[2]), onInvoke: parseTok(m[3]) });
    }
    return {
      parsed: true, name: head[1], version: head[2] || '', description: field('Description'), source: field('Source'),
      components, tokens: { alwaysOn: ao ? parseTok(ao[1])?.value ?? null : null, alwaysOnText: ao ? ao[1] : '', perComponent },
    };
  } catch { return { parsed: false, raw }; }
}
