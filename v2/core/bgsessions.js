// 背景工作留下的別家 session 黑名單 cc-client/bg-sessions.json（spec T-002 D24、R14；細節在 docs/AI/agents-session.md「清單」）。
// 沒有「不保存」旗標的 CLI（gemini -p，Q12c）跑完背景工作會在自己的家留下 chat 檔：runner 拿到 session id 就記在這裡，
// conversations.scanAll 把這些 id 從清單濾掉。只動工作台自己的檔，不刪別家的檔（R10、鐵律 3）。
//   { v:1, items: [{ agent, id, at }] }   依加入順序，最多 MAX_ITEMS 筆、丟最舊的
// add() 同步進記憶體（之後的掃描立刻看得到），寫檔經 core/store.js 的 Store（原子寫入＋序列化＋.bak）在背景做；寫檔失敗只 warn，
// 記憶體那份照樣有效到行程結束。onAdd 給 server 接 convChanged（已經進清單快照的那一筆要重掃才會消失）。
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { Store } from './store.js';
import { keyOf } from './convmeta.js';

export const BG_SESSIONS_FILE = path.join(DATA_DIR, 'bg-sessions.json');
export const MAX_ITEMS = 500;

export function normalizeBgSessions(raw) {
  const src = raw && typeof raw === 'object' && Array.isArray(raw.items) ? raw.items : [];
  const byKey = new Map();
  for (const e of src) {
    const k = e && typeof e === 'object' ? keyOf(e.agent, e.id) : null;
    if (!k) continue;
    byKey.delete(k); // 重複的以最後一次為準（排到最後）
    byKey.set(k, { agent: e.agent, id: e.id, at: Number.isFinite(e.at) ? e.at : 0 });
  }
  return { v: 1, items: [...byKey.values()].slice(-MAX_ITEMS) };
}

/** file 可注入（測試）。同一個檔請只建一個（記憶體為真相）。 */
export function createBgSessions({ file = BG_SESSIONS_FILE, now = Date.now } = {}) {
  const store = new Store(file, normalizeBgSessions);
  const pending = new Set(); // 已 add、還沒（或寫不進）檔案的 key
  const listeners = new Set();
  let cached = null, cachedOf = null; // 最近一次 keys() 的結果與它對應的 store.data（沒變就共用）
  return {
    file,
    /** 記一筆。id 不是 UUID、agent 不合格 → false（不寫）。回 Promise<boolean>：寫進檔案了沒（不必 await；失敗不拋） */
    add(agent, id) {
      const k = keyOf(agent, id);
      if (!k) return Promise.resolve(false);
      pending.add(k); cached = null;
      for (const fn of listeners) { try { fn(k); } catch (e) { console.warn('[cc] bg-sessions 通知失敗：', e?.message || e); } }
      return store.update((d) => { d.items = d.items.filter((e) => keyOf(e.agent, e.id) !== k); d.items.push({ agent, id, at: now() }); })
        .then(() => { pending.delete(k); cached = null; return true; }, (e) => { console.warn('[cc] bg-sessions.json 寫入失敗（這次執行期間照樣不列）：', e?.message || e); return false; });
    },
    /** Set<'<agent>:<id>'>：檔案裡的＋還沒寫進去的。檔案只在第一次讀（Store 之後以記憶體為準） */
    async keys() {
      const d = await store.get();
      if (cached && cachedOf === d) return cached;
      const s = new Set(d.items.map((e) => keyOf(e.agent, e.id)));
      for (const k of pending) s.add(k);
      cached = s; cachedOf = d;
      return s;
    },
    async has(agent, id) { const k = keyOf(agent, id); return !!k && (await this.keys()).has(k); },
    /** 有新的一筆時呼叫 fn(key)（server：convChanged）。回取消函式 */
    onAdd(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

export const bgSessions = createBgSessions();
