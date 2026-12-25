// slowget.js — 設定頁裡會跑 claude CLI 的慢請求（插件狀態、Claude 帳號）：CLI 卡住時要等到逾時，期間佔著瀏覽器對這台主機的連線
// （HTTP/1.1 最多 6 條），其他 /api 就得排隊。同一個網址（＋同一個 agent）還在等就共用（同一頁重開、重畫不重送）；換到別頁或關掉設定時
// abortSlow() 中止，伺服器那邊會收掉子行程。fresh：剛改過狀態（存了 token、插件有變）要新的結果，中止舊的再送。
// agent：這個請求改報指定的 agent（Agent 頁的 Claude 列一律報 claude，不看目前分頁，#120 AC11.5）。中止的回 { aborted:true }。
import { api } from '../api.js';

const slow = new Map();
export function slowGet(url, { fresh = false, agent } = {}) {
  const key = agent === undefined ? url : `${url}\n${agent}`;
  let e = slow.get(key);
  if (e && fresh) { e.ac.abort(); slow.delete(key); e = null; }
  if (!e) {
    const ac = new AbortController();
    const opts = agent === undefined ? { signal: ac.signal } : { signal: ac.signal, agent };
    const me = e = { ac, p: api.get(url, opts).then((r) => (ac.signal.aborted ? { ok: false, aborted: true } : r), (err) => { if (ac.signal.aborted) return { ok: false, aborted: true }; throw err; }) };
    const done = () => { if (slow.get(key) === me) slow.delete(key); };
    e.p.then(done, done);
    slow.set(key, e);
  }
  return e.p;
}
export function abortSlow() { for (const e of slow.values()) e.ac.abort(); slow.clear(); }
