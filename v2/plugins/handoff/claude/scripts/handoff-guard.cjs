#!/usr/bin/env node
// Stop hook：檢查回覆結尾的「📌 接續」小報告，並存給工作台顯示。
// - 該輪有動手（寫入類工具 ≥1 或工具呼叫 ≥ TOOL_MIN）卻沒附 → block 一次要求補上；格式不到位也 block 一次。
// - 有附就原文存到 ~/.claude/handoff/<sessionId>.md；frontmatter 的 issues 累積本對話動過的 issue 編號。
// - stop_hook_active（補寫後那次）只存不擋，避免迴圈；那次仍沒附接續時只在既有接續檔的 frontmatter 記 missed（不建檔）。
// - 任何錯誤一律放行（fail-open）。
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

// >>> 自動產生、勿手改：共用待辦解析器（來源 v2/web/js/issue-line.js；重產：node tools/gen-hook-parser.mjs）
const IL = (() => {
// 共用待辦解析器（T-037）：待辦行、待確認、驗證題的正規式與小工具，純 ESM，不碰 DOM 也不碰 node API。
// 字面照 533c7cb 的 v2/core/issues.js 與 handoff-guard.cjs，行為不得改（v2/test/issue-line.test.js 守）。

// 狀態字元類別的 source；非錨定使用方自行包成 RegExp
const STATUS_CLASS = '[ xX~?-]';
const STATUS_OF = { ' ': 'todo', '~': 'doing', '?': 'wait', x: 'done', X: 'done', '-': 'cancel' };
const SYMBOL_OF = { todo: ' ', doing: '~', wait: '?', done: 'x', cancel: '-' };

// 編號片段的 source，不含前後界，給非錨定使用方自行加原本的前後界
const ID_BODY = '[A-Za-z][A-Za-z0-9]{0,11}-\\d+';
const ID_RE = /^[A-Za-z][A-Za-z0-9]{0,11}-\d{1,4}$/;

// 整行純判定（hook 用，沒有尾端擷取）
const LINE_RE = /^\s*(?:[-*+]\s*)?\[([ xX~?-])\]\s*([A-Za-z][A-Za-z0-9]{0,11}-\d{1,4})(?![\w-])/;
// 整行取尾端文字（core 用）：m[1] 狀態、m[2] 編號、m[3] 其餘
const LINE_TAIL_RE = /^\s*(?:[-*+]\s*)?\[([ xX~?-])\]\s*([A-Za-z][A-Za-z0-9]{0,11}-\d{1,4})(?![\w-])\s*(.*)$/;

// 待確認區塊：標頭、題目、驗證題子行
const ASK_HEAD_RE = /^\s*(?:[-*+]\s*)?待確認\s*[：:]?\s*$/;
const ASK_ITEM_RE = /^\s*(?:[-*+]\s*)?(?:\d{1,2}[.、)]\s*)(.+)$/;
const SUB_RE = /^\s*[-*+]\s*(前置|步驟\s*\d{1,2}|預期(?:\s*\d{1,2})?)\s*[：:]\s*(.*)$/;
const VERIFY_REF_RE = /[（(]\s*驗證預期\s*([\d\s、,，]+?)\s*[）)]\s*$/;

// 前導空白數，tab 算 4
const indentOf = (line) => line.match(/^\s*/)[0].replace(/\t/g, '    ').length;
return { STATUS_CLASS, STATUS_OF, SYMBOL_OF, ID_BODY, ID_RE, LINE_RE, LINE_TAIL_RE, ASK_HEAD_RE, ASK_ITEM_RE, SUB_RE, VERIFY_REF_RE, indentOf };
})();
// <<< 自動產生結束

const MARK = /(^|\n)[ \t>*_]*📌\s*接續/; // 要獨立成行；正文裡提到「📌 接續」不算
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell', 'Agent', 'Workflow', 'Skill']);
const TOOL_MIN = 4;            // 純唯讀工具也算「有做事」的門檻（Read/Grep 很多＝分析工作，值得留接續）
const TAIL_BYTES = 1024 * 1024; // 只讀 transcript 檔尾
const KEEP_DAYS = 30;
const OUT_DIR = path.join(process.env.HOME || process.env.USERPROFILE || os.homedir(), '.claude', 'handoff');
const FORMAT = [
  '📌 接續',
  '- 主題：…（選填，30 字內，說明這個對話在做什麼）',
  '- 目前：…（白話 1–3 句，讓離開很久的人 30 秒內看懂做到哪、卡在哪；不列檔名、commit）',
  '- 下一步：〔Claude〕接著要做的一件事｜或〔我〕要回覆／確認的一件事（選項放句尾，例：要關 Analytics 嗎？（是／否））',
  '- 待辦：（只列本輪有變動的 issue，同步寫進工作目錄的 ISSUES.md；沒有就寫「無變動」）',
  '  - [ ] ABC-07 〔負責：我／Claude／外部：誰〕〔類型〕標題｜優先：高／中／低｜下一步：…｜完成：…',
].join('\n');
const STATE_MAX = 200; // 「目前」字數上限（約 30 秒讀完）
const REASON = '這輪有動手但回覆結尾沒有接續小報告。請在結尾補上（不重述過程）：\n' + FORMAT;
// issue 行（IL.LINE_RE）、待確認標頭、驗證題的正規式與 indentOf 都來自內嵌的共用解析器（見上方自動產生區塊）
const { ASK_HEAD_RE, ASK_ITEM_RE, SUB_RE, VERIFY_REF_RE, indentOf } = IL;
// 不該開 issue 的例行操作（狀態工具查得到、一個動作就完成）：只檢查未結案的行，結案（[x]／[-]）的放行讓舊項目能收掉
const ROUTINE_RE = /(^|[^\w])push(?![\w-])|推送|刪(除)?[^｜]{0,12}分支|branch\s+-[dD]|重開|重新(登入|啟動)|\/compact/i;
const SELF_AS_EXT_RE = /〔外部\s*[：:]\s*(使用者|用戶|我|你)\s*〕/;

// 驗證題格式（T-005）：與 v2/core/issues.js 的 SUB_RE／verifyBad 同一套判定（verifyBad 簽名不同，是共用解析器的已知例外，plugins.test.js 有對照測試）
// 最後一行句尾的選項括號（可接「預設：…」「→ 答案」）：有斜線分隔才算選項
const OPT_TAIL_RE = /[（(]([^（）()]*[／/][^（）()]*)[）)]\s*(?:預設\s*[：:][^→]*?)?\s*(?:→.*)?$/;
const subLabel = (s) => { const m = s.match(/^(前置|步驟|預期)\s*(\d*)$/); return m[2] ? `${m[1]} ${Number(m[2])}` : m[1]; };
function verifyBad(text, lines, hasOptions) {
  if (!/^AC\d+\.\d+/.test(text) || !lines.length) return [];
  const bad = [];
  if (/AC\d+\.\d+|(?<![A-Za-z])B\d+\b/.test(text.replace(/^AC\d+\.\d+/, ''))) bad.push('一題放了多個 AC');
  const steps = lines.filter((l) => l.label.startsWith('步驟')), exps = lines.filter((l) => l.label.startsWith('預期'));
  if (!steps.length) bad.push('缺步驟');
  if (!exps.length) bad.push('缺預期');
  if (!hasOptions) bad.push('缺選項');
  if (lines.some((l) => [...l.text.replace(VERIFY_REF_RE, '').trim()].length > 80)) bad.push('子行超過 80 字');
  const nums = exps.map((l) => Number(l.label.split(' ')[1]) || 0);
  if (nums.some((n, i) => n !== i + 1)) bad.push('預期沒編號或編號不連續');
  const refs = steps.flatMap((l) => ((l.text.match(VERIFY_REF_RE) || [])[1] || '').split(/[\s、,，]+/).filter(Boolean).map(Number));
  if (refs.some((n) => !nums.includes(n))) bad.push('步驟指到不存在的預期');
  if (nums.some((n) => n && !refs.includes(n))) bad.push('有預期沒有步驟驗證');
  return bad;
}
// ISSUES.md 全文 → Map(id → [{ text, bad }])；只收 issue 行底下「待確認：」區塊的題目
function verifyAsks(text) {
  const out = new Map();
  let cur = null;
  const close = () => {
    if (!cur || (!cur.inAsk && out.has(cur.id))) return; // 同 id 後行沒有區塊時沿用前面的待確認
    out.set(cur.id, cur.asks.map((a) => {
      const last = a.lines.length ? a.lines[a.lines.length - 1] : null;
      const tailOf = last ? last.text : a.text;
      const m = tailOf.match(OPT_TAIL_RE);
      if (m && last) last.text = tailOf.slice(0, m.index).trim();
      const q = last ? a.text : (m ? a.text.slice(0, m.index).trim() : a.text);
      return { text: q, bad: verifyBad(q.trim(), a.lines, !!m || cur.verify) };
    }));
  };
  for (const line of text.split(/\r?\n/)) {
    const im = line.match(IL.LINE_RE);
    if (im) { close(); cur = { id: im[2].toUpperCase(), indent: indentOf(line), inAsk: false, asks: [], verify: /〔驗證〕/.test(line) }; continue; }
    if (!cur || !line.trim()) continue;
    if (indentOf(line) <= cur.indent) { close(); cur = null; continue; }
    if (ASK_HEAD_RE.test(line)) { cur.inAsk = true; cur.asks.length = 0; continue; }
    if (!cur.inAsk) continue;
    const a = cur.asks[cur.asks.length - 1];
    const sub = a && line.match(SUB_RE);
    if (sub) { a.lines.push({ label: subLabel(sub[1]), text: sub[2].trim() }); continue; }
    const m = line.match(ASK_ITEM_RE);
    if (m) cur.asks.push({ text: m[1].trim(), lines: [] });
    else if (a) { if (a.lines.length) a.lines[a.lines.length - 1].text += ' ' + line.trim(); else a.text += ' ' + line.trim(); }
    else cur.asks.push({ text: line.trim().replace(/^[-*+]\s*/, ''), lines: [] });
  }
  close();
  return out;
}

function readStdin() {
  try { return fs.readFileSync(0, 'utf8'); } catch { return ''; }
}
function tailLines(file) {
  const size = fs.statSync(file).size;
  const n = Math.min(size, TAIL_BYTES);
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(n);
  fs.readSync(fd, buf, 0, n, size - n);
  fs.closeSync(fd);
  const lines = buf.toString('utf8').split('\n');
  if (n < size) lines.shift(); // 第一行可能被截斷
  const out = [];
  for (const l of lines) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch { /* 截斷行 */ } }
  return out;
}
// 不是人打的 user 項目：Stop hook 回饋（isMeta＋「Stop hook feedback:」開頭）、斜線指令包裝、中斷標記
const NOT_TYPED_RE = /^\s*(?:Stop hook feedback:|<command-name>|<command-message>|<command-args>|<local-command-stdout>|<local-command-stderr>|<local-command-caveat>|\[Request interrupted)/;
const isRealUser = (e) => {
  if (e.type !== 'user' || e.isSidechain || e.isMeta) return false;
  const c = e.message && e.message.content;
  if (typeof c === 'string') return !NOT_TYPED_RE.test(c);
  if (!Array.isArray(c) || c.some((b) => b && b.type === 'tool_result')) return false;
  const t = c.filter((b) => b && b.type === 'text').map((b) => b.text || '').join('\n');
  return !NOT_TYPED_RE.test(t);
};
// 取「這一輪」：從檔尾回溯到最近一則真實使用者訊息；讀取窗口內找不到時 hasStart=false（整個窗口都算進來）
function currentTurn(entries) {
  let i = entries.length - 1;
  while (i >= 0 && !isRealUser(entries[i])) i--;
  const turn = entries.slice(i + 1).filter((e) => e.type === 'assistant' && !e.isSidechain && e.message && Array.isArray(e.message.content));
  return { turn, hasStart: i >= 0 };
}
function analyze(turn) {
  let tools = 0, writes = 0, lastText = '', marked = false;
  for (const e of turn) {
    for (const b of e.message.content) {
      if (!b) continue;
      if (b.type === 'tool_use') { tools++; if (WRITE_TOOLS.has(b.name)) writes++; }
      else if (b.type === 'text' && b.text && b.text.trim()) { lastText = b.text; if (MARK.test(b.text)) marked = true; }
    }
  }
  return { tools, writes, lastText, marked };
}
// 從最後一個獨立成行的「📌 接續」取到結尾，避免正文提到它時連正文一起存
function extractBlock(text) {
  const re = new RegExp(MARK.source, 'g');
  let at = -1, m;
  while ((m = re.exec(text))) at = m.index + m[1].length;
  return at < 0 ? null : text.slice(at).replace(/\s+$/, '');
}
// 標籤：新名「主題」「目前」；舊名「目前狀態」「這輪做了」照樣接受。正則先比對長名稱（目前狀態 在 目前 之前），否則「目前狀態：x」會被當成「目前」後接「狀態：x」
const SEC_OF = { 主題: 'topic', 目前狀態: 'state', 這輪做了: 'state', 目前: 'state', 下一步: 'next', 本對話待辦: 'todo', 待辦: 'todo' };
function sections(block) {
  const sec = { topic: [], state: [], next: [], todo: [] };
  let cur = null;
  for (const ln of block.split(/\r?\n/)) {
    const m = ln.match(/^\s*[-*]\s*(?:\*\*)?(主題|目前狀態|這輪做了|目前|下一步|本對話待辦|待辦)(?:\*\*)?\s*[：:]\s*(.*)$/);
    if (m) { cur = SEC_OF[m[1]]; if (m[2].trim()) sec[cur].push(m[2].trim()); continue; }
    if (cur && ln.trim()) sec[cur].push(ln.trim());
  }
  return sec;
}
const issueIdsOf = (block) => sections(block).todo.map((l) => l.match(IL.LINE_RE)).filter(Boolean).map((m) => m[2].toUpperCase());
// 格式問題：回傳要提醒的句子（空陣列＝通過）
function problems(block, dir) {
  const out = [];
  const { state, next, todo } = sections(block);
  // 下一步是承上啟下用的「一件事」：編號／條列超過一項就是寫成待辦清單了
  const nextCount = next.filter((l) => /^(\d{1,2}[.、)]|[-*]\s)/.test(l)).length + (next.some((l) => /\s\d{1,2}[.、)]\s*〔/.test(l)) ? 1 : 0);
  if (nextCount > 1) out.push('「下一步」只寫一件：Claude 接著要做的事，或要使用者回覆／確認的事；其他事項放進「待辦」（ISSUES.md）');
  const st = state.join('');
  if (!st) out.push('缺「目前」：用白話 1–3 句說明做到哪、卡在哪');
  else if (st.length > STATE_MAX) out.push(`「目前」太長（${st.length} 字）：用白話 1–3 句、${STATE_MAX} 字內講做到哪、卡在哪，不列檔名與 commit`);
  const openLines = todo.filter((l) => { const m = l.match(IL.LINE_RE); return m && !/[xX-]/.test(m[1]); });
  const routine = openLines.filter((l) => ROUTINE_RE.test(l.replace(IL.LINE_RE, '').split('｜')[0])).map((l) => l.match(IL.LINE_RE)[2].toUpperCase());
  if (routine.length) out.push(`${routine.join('、')} 是例行操作（push／刪分支／重開／重新登入這類一個動作就完成、狀態工具查得到的事），不開 issue：改放「下一步」，已開的在 ISSUES.md 改成 [-] 取消`);
  const selfExt = todo.filter((l) => IL.LINE_RE.test(l) && SELF_AS_EXT_RE.test(l)).map((l) => l.match(IL.LINE_RE)[2].toUpperCase());
  if (selfExt.length) out.push(`${selfExt.join('、')} 的負責人寫成〔外部：使用者〕：使用者本人要寫〔我〕，〔外部〕只給第三方`);
  const items = todo.map((l) => l.match(IL.LINE_RE)).filter(Boolean);
  if (items.length && dir) {
    const file = path.join(dir, 'ISSUES.md');
    let text = null;
    try { text = fs.readFileSync(file, 'utf8'); } catch { /* 沒有檔 */ }
    // 已結案的條目會被 issues-hint 搬到 ISSUES-archive.md：查狀態時歸檔在前、ISSUES.md 在後（同 id 以後者為準）
    if (text !== null) try { text = fs.readFileSync(path.join(dir, 'ISSUES-archive.md'), 'utf8') + '\n' + text; } catch { /* 沒有歸檔 */ }
    if (text === null) out.push(`「待辦」有 issue 行，但工作目錄沒有 ISSUES.md：請建立 ${file}，一行一條寫入（同格式）`);
    else {
      const norm = (s) => (s === 'X' ? 'x' : s);
      const cur = new Map();
      const withAsk = new Set(); // 行底下（縮排更深）有「待確認：」區塊的 id
      let owner = null;
      for (const l of text.split(/\r?\n/)) {
        const m = l.match(IL.LINE_RE);
        if (m) { cur.set(m[2].toUpperCase(), norm(m[1])); owner = { id: m[2].toUpperCase(), ind: l.match(/^\s*/)[0].length }; continue; }
        if (!owner || !l.trim()) continue;
        if (l.match(/^\s*/)[0].length <= owner.ind) owner = null;
        else if (ASK_HEAD_RE.test(l)) withAsk.add(owner.id);
      }
      const bad = items.filter((m) => cur.get(m[2].toUpperCase()) !== norm(m[1])).map((m) => m[2].toUpperCase());
      if (bad.length) out.push(`ISSUES.md 沒有同步這些變動：${bad.join('、')}。先重讀最新版，再改對應行的狀態／內容（新項目加一行）`);
      const noAsk = openLines.filter((l) => /待確認/.test(l.replace(IL.LINE_RE, ''))).map((l) => l.match(IL.LINE_RE)[2].toUpperCase()).filter((id) => cur.has(id) && !withAsk.has(id));
      if (noAsk.length) out.push(`${noAsk.join('、')} 要使用者回覆待確認，但 ISSUES.md 該行底下沒有「待確認：」區塊：在 issue 行下縮排寫「  - 待確認：」，再逐題「    1. 問題（背景＋選項）」寫完整，讓使用者只讀 issue 就能回覆`);
      // 只看這一輪待辦列出的 issue（別的對話留下的題目不連累這一輪）
      const asks = verifyAsks(text);
      const listed = [...new Set(items.map((m) => m[2].toUpperCase()))];
      const badAsks = listed.flatMap((id) => (asks.get(id) || []).map((q, i) => (q.bad.length ? `${id} 第 ${i + 1} 題（${[...q.text].slice(0, 20).join('')}）：${q.bad.join('、')}` : null)).filter(Boolean));
      if (badAsks.length) out.push(`ISSUES.md 的驗證題格式不合，請照規則改寫（一題只放一個 AC、基準線寫進預期；子行「- 前置：」「- 步驟 n：」「- 預期 n：」，做完能看到結果的步驟句尾標「（驗證預期 n）」；每一子行內文不超過 80 字；（符合／不符合／沒測到）放在最後一行預期的句尾）：\n  - ${badAsks.join('\n  - ')}`);
    }
  }
  return out;
}
function save(sessionId, cwd, block) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, `${sessionId}.md`);
  // 接續本文只留最新一輪；issue 編號跨輪累積（先讀舊檔的 issues 再併上本輪的）
  let prev = [];
  try { prev = ((fs.readFileSync(file, 'utf8').match(/^issues:\s*(.*)$/m) || [])[1] || '').split(/[,\s]+/).filter(Boolean); } catch { /* 首次 */ }
  const ids = [...new Set([...prev, ...issueIdsOf(block)])];
  const body = `---\nsession: ${sessionId}\ncwd: ${cwd || ''}\nupdated: ${new Date().toISOString()}\n${ids.length ? `issues: ${ids.join(', ')}\n` : ''}---\n${block}\n`;
  fs.writeFileSync(file, body, 'utf8');
  const cutoff = Date.now() - KEEP_DAYS * 86400e3;
  for (const f of fs.readdirSync(OUT_DIR)) {
    if (!f.endsWith('.md')) continue;
    const p = path.join(OUT_DIR, f);
    try { if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p); } catch { /* */ }
  }
}
// 補寫輪仍沒附接續：只在既有接續檔的 frontmatter 加上或原位替換 `missed: <iso>` 一行（本文、updated、issues 逐字保留）。
// 檔案不存在或沒有 frontmatter 就不動；先寫暫存檔再 rename，rename 失敗退回直接寫，都失敗就刪暫存檔放行（fail-open）
function markMissed(file, iso) {
  if (!fs.existsSync(file)) return;
  let tmp = null;
  try {
    const text = fs.readFileSync(file, 'utf8');
    const fm = text.match(/^---\r?\n([\s\S]*?\r?\n)?---(\r?\n|$)/);
    if (!fm) return;
    const head = fm[0];
    const line = `missed: ${iso}`;
    let next;
    if (/^missed:.*$/m.test(head)) next = head.replace(/^missed:.*$/m, line);
    else if (/^updated:.*$/m.test(head)) next = head.replace(/^(updated:.*?)(\r?\n)/m, (_, u, nl) => `${u}${nl}${line}${nl}`);
    else { const nl = /\r\n/.test(head) ? '\r\n' : '\n'; const end = head.lastIndexOf('---'); next = head.slice(0, end) + line + nl + head.slice(end); }
    const out = next + text.slice(head.length);
    tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, out, 'utf8');
    try { fs.renameSync(tmp, file); tmp = null; } catch { fs.writeFileSync(file, out, 'utf8'); }
  } catch { /* fail-open */ } finally {
    if (tmp) try { fs.unlinkSync(tmp); } catch { /* */ }
  }
}

function main() {
  let input = {};
  try { input = JSON.parse(readStdin() || '{}'); } catch { return; }
  const { transcript_path: tp, session_id: sid, stop_hook_active: active, cwd, last_assistant_message: lam } = input;
  if (!tp || !sid || !fs.existsSync(tp)) return;
  const { turn, hasStart } = currentTurn(tailLines(tp));
  const { tools, writes, lastText: fileText, marked } = analyze(turn);
  // hook 觸發時最後一則回覆可能還沒寫進 transcript，優先用輸入帶的原文，沒這欄才退回讀檔。
  // 純文字回覆或被擋後重發的那則，檔裡這一輪可能是空的，不能因此提早結束，否則接續不會存
  const lastText = typeof lam === 'string' && lam.trim() ? lam : fileText;
  if (MARK.test(lastText)) {
    const block = extractBlock(lastText);
    save(sid, cwd, block);
    if (active) return;
    // ISSUES.md 在專案根（Claude cd 到別處時 cwd 會跟著變，CLAUDE_PROJECT_DIR 不會）
    const bad = problems(block, process.env.CLAUDE_PROJECT_DIR || cwd);
    if (bad.length) process.stdout.write(JSON.stringify({ decision: 'block', reason: '「📌 接續」要修正：\n- ' + bad.join('\n- ') + '\n修正後在結尾重附完整的接續小報告，格式：\n' + FORMAT }));
    return;
  }
  const didWork = writes >= 1 || tools >= TOOL_MIN;
  if (!didWork) return;
  // 補寫輪照舊不擋（防迴圈）；本輪起點在窗口內、本輪所有 assistant 文字都沒附接續時，才在接續檔記下「本輪未更新」
  if (active) { if (hasStart && !marked) markMissed(path.join(OUT_DIR, `${sid}.md`), new Date().toISOString()); return; }
  process.stdout.write(JSON.stringify({ decision: 'block', reason: REASON }));
}

// 測試直接 require 驗證題判定時不跑 main（不讀 stdin）
if (require.main === module) { try { main(); } catch { /* fail-open */ } }
module.exports = { verifyAsks };
