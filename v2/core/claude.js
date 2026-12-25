// claude 的模型清單（fetchModels）與背景工作共用的小工具（parseJsonLoose、sanitizeTitle、genTitle）。
// 背景工作的 spawn 不在這裡：一律經 core/bgjobs.js 的 runBackground → claude adapter 的 runner（#113）。
// 互動式 claude 的指令路徑、環境、argv 在 claude adapter（agents/claude/launch.js），這裡只借它的 claudeBinReady（spawn 前等 PATH，#109）。
import fs from 'node:fs';
import os from 'node:os';
import { claudeBinReady } from './agents/claude/launch.js';
import { spawnTracked, killTree, createFlights, queryTimeout, abortedError } from './cliquery.js';
import { runBackground } from './bgjobs.js';
export { ensureShellPath } from './shellpath.js'; // 舊的 import 路徑（remote.js、update.js）
export { pickClaudeBin } from './agents/claude/launch.js'; // 舊的 import 路徑（測試）

// 從回應挖出第一個平衡的 JSON（容忍 code fence 與前後雜訊）
export function parseJsonLoose(text, open = '{', close = '}') {
  const s = String(text || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const a = s.indexOf(open), b = s.lastIndexOf(close);
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch { /* */ } }
  return null;
}

// 模型清單：stream-json 送 SDK initialize，回應的 models 與 CLI /model 同源；不送 prompt，不計費。
// 成功的結果留到 claude 執行檔變了（自動更新）或 refresh 才重問；進行中就共用一份，帶 signal 的呼叫者全部取消了才收掉子行程（core/cliquery.js）。
export const fetchModels = createModelCache({ binReady: claudeBinReady, ask: askModels });

/** claude 執行檔的指紋；讀不到＝null（Windows 更新時會先把 exe 改名，檔案短暫不存在）。 */
export function binStamp(bin) {
  try { const real = fs.realpathSync(bin); const st = fs.statSync(real); return `${real}|${st.mtimeMs}|${st.size}`; } catch { return null; }
}

/** 模型清單的快取；執行檔換了才重問，自動重問失敗時回舊清單（refresh 失敗照樣 reject）。 */
export function createModelCache({ binReady, ask, stampOf = binStamp }) {
  let cache = null;
  const flights = createFlights();
  const query = async (signal) => {
    const bin = await binReady();
    if (signal.aborted) throw abortedError();
    const stamp = stampOf(bin); // 要在 spawn 之前取：查詢途中 claude 被更新時，下次才會再問
    const models = await ask(bin, signal);
    cache = { models, stamp };
    return models;
  };
  return async ({ refresh = false, signal } = {}) => {
    const old = cache;
    if (old && !refresh) {
      const now = stampOf(await binReady());
      if (!now || now === old.stamp) return old.models;
    }
    try { return await flights.get('models', query, { signal }); }
    catch (e) { if (old && !refresh && !signal?.aborted) return old.models; throw e; }
  };
}
function askModels(bin, signal) {
  return new Promise((resolve, reject) => {
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config'];
    let child; try { child = spawnTracked(bin, args, { cwd: os.tmpdir() }); } catch (e) { return reject(e); }
    let buf = '', err = '', done = false;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); signal.removeEventListener('abort', onAbort); killTree(child); for (const s of [child.stdout, child.stderr]) { try { s.destroy(); } catch { /* */ } } fn(v); };
    const onAbort = () => finish(reject, abortedError());
    const timer = setTimeout(() => finish(reject, new Error('逾時')), queryTimeout());
    signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i); buf = buf.slice(i + 1);
        let j; try { j = JSON.parse(l); } catch { continue; }
        const r = j.type === 'control_response' && j.response;
        if (!r || r.request_id !== 'models') continue;
        if (r.subtype !== 'success') return finish(reject, new Error(r.error || 'initialize 失敗'));
        const models = ((r.response && r.response.models) || []).filter((m) => m && typeof m.value === 'string')
          .map((m) => ({ value: m.value, resolved: m.resolvedModel || m.value, name: m.displayName || m.value, desc: m.description || '' }));
        if (!models.length) return finish(reject, new Error('回應未含模型清單'));
        return finish(resolve, models);
      }
    });
    child.stderr.on('data', (d) => { err += d; });
    child.stdin.on('error', () => {}); // 子行程先結束時寫 stdin 會 EPIPE
    child.on('error', (e) => finish(reject, e));
    child.on('close', (code) => finish(reject, new Error('claude 未回模型清單' + (code ? ` (code=${code})` : '') + (err ? ' ' + err.slice(0, 200) : ''))));
    child.stdin.end(JSON.stringify({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } }) + '\n');
  });
}

export function sanitizeTitle(s, max = 40) {
  const first = String(s || '').split('\n').map((x) => x.trim()).filter(Boolean)[0] || '';
  return first.replace(/^["「『（(#\s]+/, '').replace(/["」』）)。．.\s]+$/, '').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, max);
}

export async function genTitle(excerpt, opts = {}) {
  const prompt = `請依下面的對話內容，產生一個能一眼辨識主題的精簡標題。\n要求：繁體中文、不超過 20 字、只輸出標題本身、不要引號、不要句尾標點、不要任何說明或前綴。\n\n對話內容：\n${excerpt}`;
  const t = sanitizeTitle((await runBackground('title', { prompt, ...opts })).text);
  if (!t) throw new Error('未取得標題');
  return t;
}
