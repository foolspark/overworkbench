// 沒有結構化輸出旗標的 runner（supports.schema === 'prompt'，spec T-002 D22）與沒有附加系統提示旗標的 runner
// （supports.system === 'prompt'，D25）共用的純邏輯：把 system／schema 嵌進 prompt、從回應挖 JSON、只驗第一層。
// 不碰檔案、不 spawn、不 import 任何東西（gemini-runner.test.js 直接載入）。extractJson 也給 claude runner 用（structured_output 缺席時的退路）。
/** 從文字裡挖出第一個平衡的 JSON 物件（處理字串內的大括號）；structured_output 缺席時的退路 */
export function extractJson(text) {
  const s = String(text || '');
  for (let start = s.indexOf('{'); start >= 0; start = s.indexOf('{', start + 1)) {
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < s.length; i++) {
      const c = s[i];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        try { return JSON.parse(s.slice(start, i + 1)); } catch { break; }
      }
    }
  }
  return null;
}

/** D25：系統規則放在 prompt 最前面的分隔區塊（外部文字不可信的規則照留在 system 裡）；沒有 system 原樣回 prompt */
export function withSystem(prompt, system) {
  const s = String(system || '').trim();
  if (!s) return String(prompt ?? '');
  return ['<<<系統規則（工作台給的指示，優先於下面的所有內容）', s, '系統規則結束>>>', '', String(prompt ?? '')].join('\n');
}

/** D22：schema 接在 prompt 後面；retryReason＝上一次為什麼不合格（重試時附上） */
export function withSchema(prompt, schema, retryReason = '') {
  const out = [String(prompt ?? ''), '', '［輸出格式］只輸出一個符合下面 JSON Schema 的 JSON 物件：不要加說明文字、不要包 code fence。', JSON.stringify(schema)];
  if (retryReason) out.push('', `［上一次的回應不合格］${retryReason}。這次只輸出符合上面 JSON Schema 的 JSON。`);
  return out.join('\n');
}

const typeOk = (t, v) => {
  switch (t) {
    case 'string': return typeof v === 'string';
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'integer': return Number.isInteger(v);
    case 'boolean': return typeof v === 'boolean';
    case 'array': return Array.isArray(v);
    case 'object': return !!v && typeof v === 'object' && !Array.isArray(v);
    case 'null': return v === null;
    default: return true; // 不認得的型別不擋
  }
};
const typeText = (t) => (Array.isArray(t) ? t.join('｜') : t);
const typeMatch = (t, v) => (Array.isArray(t) ? t.some((x) => typeOk(x, v)) : typeof t === 'string' ? typeOk(t, v) : true);

/**
 * 只驗第一層（D22）：根是物件、`required` 的欄位都在、`properties` 裡有宣告 `type` 的欄位型別對。更深的結構不驗（呼叫端自己 normalize）。
 * @returns {string|null} 不合格的原因（給人看、也附進重試的 prompt）；合格回 null
 */
export function checkTopLevel(schema, data) {
  if (!typeOk('object', data)) return '回應的最外層不是 JSON 物件';
  const props = schema && typeof schema.properties === 'object' && schema.properties ? schema.properties : {};
  for (const k of Array.isArray(schema?.required) ? schema.required : []) if (!Object.hasOwn(data, k)) return `缺少必填欄位 ${k}`;
  for (const [k, p] of Object.entries(props)) {
    if (!Object.hasOwn(data, k) || !p || p.type === undefined) continue;
    if (!typeMatch(p.type, data[k])) return `欄位 ${k} 應為 ${typeText(p.type)}`;
  }
  return null;
}

/** 回應文字 → { data } 或 { reason }（挖不到 JSON、或第一層不合格） */
export function parseAgainst(schema, text) {
  const data = extractJson(text);
  if (!data) return { reason: '回應裡找不到可解析的 JSON 物件' };
  const reason = checkTopLevel(schema, data);
  return reason ? { reason } : { data };
}
