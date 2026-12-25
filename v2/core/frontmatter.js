// 極簡 YAML frontmatter（key: value／key: [a, b]／key:\n  - item）。
// 寫入一律經 serialize：值去換行、必要時用 JSON 字串包起來，防止「AI 產的標題含換行 → 偽造欄位」。
export function parse(text) {
  const src = String(text || '');
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?/);
  if (!m) return { data: {}, body: src };
  const data = {}; let lastKey = null;
  for (const raw of m[1].split(/\r?\n/)) {
    const li = raw.match(/^\s+-\s+(.*)$/);
    if (li && lastKey) { if (!Array.isArray(data[lastKey])) data[lastKey] = []; data[lastKey].push(unq(li[1])); continue; }
    const kv = raw.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    lastKey = kv[1]; const v = kv[2].trim();
    if (v.startsWith('[') && v.endsWith(']')) data[lastKey] = v.slice(1, -1).split(',').map((x) => unq(x.trim())).filter(Boolean);
    else data[lastKey] = v === '' ? '' : unq(v);
  }
  return { data, body: src.slice(m[0].length) };
}

function unq(v) {
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) { try { return JSON.parse(v); } catch { return v.slice(1, -1); } }
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

const NEEDS_QUOTE = /^[\s\-?:,[\]{}#&*!|>'"%@`]|: | #|^\d/;
function scalar(v) {
  const s = String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
  return s === '' || NEEDS_QUOTE.test(s) ? JSON.stringify(s) : s;
}

export function serialize(data, body = '') {
  const lines = ['---'];
  for (const [k, v] of Object.entries(data)) {
    if (v == null) continue;
    if (Array.isArray(v)) lines.push(`${k}: [${v.map((x) => scalar(String(x).replace(/,/g, '，'))).join(', ')}]`);
    else lines.push(`${k}: ${scalar(v)}`);
  }
  lines.push('---', '');
  return lines.join('\n') + String(body).replace(/^\r?\n/, '');
}

export function setFields(text, fields) {
  const { data, body } = parse(text);
  return serialize({ ...data, ...fields }, body);
}
