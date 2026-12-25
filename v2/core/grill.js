// 一次問完（grill 插件）：Claude 把一輪問題寫成 JSON 到 CC_WB_ASK 指的檔（App spawn claude 時帶的環境變數，一個終端一個檔），
// App 監看 asks/ 開面板逐題作答，答完把回覆送回同一個終端，並把題目＋回答附加到 asks/records/ 的 Markdown（之後整理 spec 用）。
// 終端 id 在 /clear、continued-in 換 session 後不變，所以用它而不是 session id 當檔名。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './paths.js';

export const ASK_DIR = path.join(DATA_DIR, 'asks');
export const RECORD_DIR = path.join(ASK_DIR, 'records');
const TERM_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const askFile = (termId) => path.join(ASK_DIR, `${termId}.json`);

const str = (v, max) => String(v ?? '').trim().slice(0, max);
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const slug = (s) => str(s, 40).replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') || '未命名';

// 推薦答案對到哪個選項：完全相同，或只寫了代號（「A」對「A 只做面板」）
function recIndex(options, rec) {
  if (!rec) return -1;
  const i = options.indexOf(rec); if (i >= 0) return i;
  const code = rec.match(/^([A-Za-z0-9]{1,2})(?:[\s.、:：)]|$)/)?.[1];
  return code ? options.findIndex((o) => o === code || o.startsWith(code + ' ') || new RegExp(`^${code}[.、:：)]`).test(o)) : -1;
}

// Claude 寫的 JSON → 固定形狀；格式不對丟錯（面板不顯示）
export function normalize(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.questions)) throw new Error('缺 questions 陣列');
  const seen = new Set();
  const questions = raw.questions.slice(0, 30).map((q, i) => {
    if (!q || typeof q !== 'object') throw new Error(`第 ${i + 1} 題不是物件`);
    let id = str(q.id, 12) || `Q${i + 1}`; if (seen.has(id)) id = `Q${i + 1}`; seen.add(id);
    const options = (Array.isArray(q.options) ? q.options : []).map((o) => str(o, 300)).filter(Boolean).slice(0, 8);
    const title = str(q.title, 120), body = str(q.body, 2000);
    if (!title && !body) throw new Error(`第 ${i + 1} 題沒有內容`);
    let rec = str(q.rec, 600);
    const ri = recIndex(options, rec); if (ri >= 0) rec = options[ri];
    return { id, title: title || body.slice(0, 40), body, options, rec, recOpt: ri >= 0, why: str(q.why, 600) };
  });
  if (!questions.length) throw new Error('questions 是空的');
  return { topic: str(raw.topic, 80) || '未命名主題', round: Math.max(1, Number(raw.round) | 0 || 1), questions };
}

export async function read(termId) {
  if (!TERM_RE.test(String(termId))) return null;
  const f = askFile(termId);
  let txt, st; try { [txt, st] = await Promise.all([fsp.readFile(f, 'utf8'), fsp.stat(f)]); } catch { return null; }
  let ask; try { ask = normalize(JSON.parse(txt.replace(/^﻿/, ''))); } catch (e) { return { termId, error: String(e.message || e), at: st.mtimeMs }; }
  return { termId, ...ask, at: st.mtimeMs, record: recordPath(ask, new Date(st.mtimeMs)) };
}
export const recordPath = (ask, d = new Date()) => path.join(RECORD_DIR, `${ymd(d)}_${slug(ask.topic)}.md`);

// answers：{ [題號]: { v: 答案文字, how: 'rec'|'pick'|'own'|'skip' } }；沒有的題當略過
export function recordMd(ask, answers, { at = new Date(), cwd = '' } = {}) {
  const HOW = { rec: '採推薦', pick: '選項', own: '自己寫', skip: '略過' };
  const out = [`## 第 ${ask.round} 輪（${ymd(at)} ${hm(at)}）`, ''];
  for (const q of ask.questions) {
    const a = answers?.[q.id];
    const skip = !a || a.how === 'skip' || !str(a.v, 1);
    out.push(`### ${q.id} ${q.title}`, '');
    if (q.body && q.body !== q.title) out.push(q.body, '');
    if (q.options.length) out.push(`- 選項：${q.options.join('／')}`);
    if (q.rec) out.push(`- 推薦：${q.rec}${q.why ? `（${q.why}）` : ''}`);
    out.push(`- **回答：${skip ? '（略過，先不決定）' : str(a.v, 2000)}**${skip ? '' : `（${HOW[a.how] || '選項'}）`}`, '');
  }
  return { head: `# 一次問完：${ask.topic}\n\n${cwd ? `工作目錄：${cwd}\n\n` : ''}`, body: out.join('\n') + '\n' };
}

// 作答完成：附加到紀錄檔、移除題目檔。回傳紀錄檔路徑
export async function finish(termId, answers, { cwd = '', at = new Date() } = {}) {
  const ask = await read(termId);
  if (!ask) throw new Error('找不到這一輪的題目（可能已經作答過）');
  if (ask.error) throw new Error('題目格式不對：' + ask.error);
  const { head, body } = recordMd(ask, answers, { at, cwd });
  await fsp.mkdir(RECORD_DIR, { recursive: true });
  const exists = fs.existsSync(ask.record);
  await fsp.appendFile(ask.record, (exists ? '' : head) + body, 'utf8');
  await fsp.rm(askFile(termId), { force: true });
  return { record: ask.record };
}

export const dismiss = (termId) => (TERM_RE.test(String(termId)) ? fsp.rm(askFile(termId), { force: true }) : Promise.resolve());

// 伺服器重啟後終端 id 全換新：舊的題目檔都沒有對象了
export async function clearStale() {
  let names = []; try { names = await fsp.readdir(ASK_DIR); } catch { return; }
  await Promise.all(names.filter((n) => n.endsWith('.json')).map((n) => fsp.rm(path.join(ASK_DIR, n), { force: true }).catch(() => {})));
}
