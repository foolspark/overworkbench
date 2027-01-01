// claude 的即時狀態（#143）：每個互動 claude 行程會寫 <claude 的家>/sessions/<pid>.json（/exit 即刪），
// 帶 status（實測 idle／busy／waiting，另有 shell）、name／nameSource、startedAt、sessionId。轉換延遲 < 1 秒。
// 無官方文件的內部檔：讀不到、格式不對一律回 null，呼叫端退回現行的判定（前端依 PTY 輸出推測）。
// 同目錄的 <pid>.<hash>.key 是機密：這裡只用「追蹤中的 pid」組出 <pid>.json 去讀，不列目錄，watch 給的檔名只拿來挑 pid。
// 載入本檔與建立 watch 都不碰檔案；start() 之後才監看／讀取（claude 停用時呼叫端不 start，就不碰 claude 的檔）。
// 細節見 docs/AI/agents.md「live」。
import fs from 'node:fs';
import path from 'node:path';

export const LIVE_STATUSES = Object.freeze(['idle', 'busy', 'waiting']);
const NAME_SOURCES = ['derived', 'user'];
const STALE_MS = 10_000; // 檔裡的 startedAt 比追蹤值早超過這麼多＝不是這個行程（pid 重用、當掉留下的殘檔）
const FILE_RE = /^(\d+)\.json$/;
const str = (v) => (typeof v === 'string' ? v : null);
const isPid = (p) => Number.isSafeInteger(p) && p > 0;

/**
 * 解析一份 sessions/<pid>.json。
 * 回 undefined＝解析不了（多半寫到一半，呼叫端沿用上一次）；null＝不是這個行程的檔或格式不對；
 * 否則凍結的 { pid, sessionId, cwd, startedAt, name, nameSource, status, raw }：status 只收 LIVE_STATUSES（其他→null），raw＝原始 status 字串。
 * 只挑這幾欄，檔裡其他欄位（socket 路徑、版本、時間戳）不外流。
 * @param {string} text
 * @param {{ pid: number, startedAt?: number }} track 追蹤的行程：pid 要完全相等；給了 startedAt（ms）就拒絕早超過 10 秒的檔
 */
export function parseLive(text, { pid, startedAt } = {}) {
  if (!isPid(pid)) return null;
  let j;
  try { j = JSON.parse(text); } catch { return undefined; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  if (j.pid !== pid) return null;
  if (Number.isFinite(startedAt) && !(Number.isFinite(j.startedAt) && j.startedAt >= startedAt - STALE_MS)) return null;
  const raw = str(j.status);
  return Object.freeze({
    pid,
    sessionId: str(j.sessionId),
    cwd: str(j.cwd),
    startedAt: Number.isFinite(j.startedAt) ? j.startedAt : null,
    name: str(j.name),
    nameSource: NAME_SOURCES.includes(j.nameSource) ? j.nameSource : null,
    status: LIVE_STATUSES.includes(raw) ? raw : null,
    raw,
  });
}

const same = (a, b) => (a === b) || (!!a && !!b && JSON.stringify(a) === JSON.stringify(b));

/**
 * 監看追蹤中的 pid 的狀態檔：fs.watch（目錄）＋約 pollMs 一次的 stat 輪詢當退路（watch 漏事件、目錄當時不存在、watcher 出錯）。
 * 全部可注入（測試）：read(p)→Promise<string>、stat(p)→Promise<{mtimeMs,size}>、watch(dir, cb)→{ close, on('error') }、timers={ setInterval, clearInterval }。
 * onChange(pid, value|null) 只在輸出真的變了才呼叫。目錄不存在時不建立（那是 claude 的家），輪詢每次重試 watch。
 * stop() 後 get 一律 null，原本有值的發 onChange(null)（追蹤清單保留，再 start 重讀）；重新 track 同一個 pid 也一樣；untrack 不發。
 * refresh(pid) 不等 watch／輪詢、當場重讀，回讀完的值（讀失敗、寫到一半沿用上一次）：relay 寫入前用（docs/AI/relay.md）。
 * @returns {{ track(pid:number, opts?:{startedAt?:number}):void, untrack(pid:number):void, start():void, stop():void, get(pid:number):object|null, refresh(pid:number):Promise<object|null> }}
 */
export function createLiveWatch({
  dir,
  read = (p) => fs.promises.readFile(p, 'utf8'),
  stat = (p) => fs.promises.stat(p),
  watch = (d, cb) => fs.watch(d, cb),
  timers = { setInterval, clearInterval },
  pollMs = 2000,
  onChange = () => {},
} = {}) {
  if (typeof dir !== 'string' || !dir) throw new Error('createLiveWatch：dir 必填');
  const tracked = new Map(); // pid → { startedAt, value, seq, sig, inflight }
  let running = false, watcher = null, timer = null, warned = false;
  const fileOf = (pid) => path.join(dir, `${pid}.json`);
  const warn = (e) => { if (!warned) { warned = true; console.warn('[cc] claude sessions 監看出錯（改靠輪詢）：', e?.message || e); } };

  const emit = (pid, v) => { try { onChange(pid, v); } catch (e) { console.warn('[cc] live onChange 出錯：', e?.message || e); } };
  const set = (pid, t, v) => {
    if (same(t.value, v)) return;
    t.value = v;
    emit(pid, v);
  };
  // 每次檢查帶序號：較舊的檢查晚回來、或回來時已 untrack／stop／重新 track（換了物件）就丟掉。
  // 先 stat 記下 mtime＋size：輪詢（force=false）看它沒變就不讀；watch 事件與 track 一律讀（force）
  // 輪詢遇到還在進行的讀檔就跳過：不然它會遞增序號讓那次（watch 觸發的強制讀）作廢，mtime 解析度粗時自己又因 sig 相同不讀，兩邊都沒更新
  const current = (pid, t, seq) => running && tracked.get(pid) === t && t.seq === seq;
  async function refresh(pid, force = true) {
    const t = tracked.get(pid);
    if (!running || !t) return;
    if (!force && t.inflight > 0) return;
    const seq = ++t.seq;
    t.inflight++;
    t.last = check(pid, t, seq, force);
    try { await t.last; } finally { t.inflight--; }
  }
  async function check(pid, t, seq, force) {
    let sig = null, gone = false;
    try { const s = await stat(fileOf(pid)); sig = `${s.mtimeMs}:${s.size}`; } catch (e) { gone = e?.code === 'ENOENT' || e?.code === 'ENOTDIR'; }
    if (!current(pid, t, seq)) return;
    if (gone) { t.sig = null; set(pid, t, null); return; } // 不存在（還沒寫、行程結束、目錄沒有）：不必再讀
    if (!force && sig !== null && sig === t.sig) return;
    let text;
    try { text = await read(fileOf(pid)); } catch (e) {
      if (!current(pid, t, seq)) return;
      if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') { t.sig = null; set(pid, t, null); } // 行程結束（檔被刪）
      return; // 其他錯誤（Windows 寫入中的 EBUSY／EPERM）沿用上一次，下次輪詢再讀
    }
    if (!current(pid, t, seq)) return;
    const v = parseLive(text, { pid, startedAt: t.startedAt });
    if (v === undefined) return; // 寫到一半：沿用上一次，sig 不記（下次輪詢再讀）
    t.sig = sig;
    set(pid, t, v);
  }

  function openWatch() {
    if (watcher || !running) return;
    let w;
    try {
      w = watch(dir, (ev, f) => {
        if (!f) { for (const pid of tracked.keys()) refresh(pid); return; }
        const m = FILE_RE.exec(path.basename(String(f)));
        const pid = m ? Number(m[1]) : NaN;
        if (tracked.has(pid)) refresh(pid);
      });
    } catch (e) { if (e?.code !== 'ENOENT') warn(e); return; } // 目錄還不存在：輪詢下次再試
    w.unref?.(); // 跟 interval 一樣不撐住行程（漏呼叫 stop 時 cc web／測試才結束得了）
    w.on?.('error', (e) => {
      warn(e);
      try { w.close(); } catch { /* */ }
      if (watcher === w) watcher = null;
    });
    watcher = w;
  }
  const tick = () => { openWatch(); return Promise.all([...tracked.keys()].map((pid) => refresh(pid, false))); };

  return {
    // 重新 track 同一個 pid（pid 重用、換 startedAt）：原本有值就先發 onChange(null)，訂閱端與 get 一致
    track(pid, { startedAt } = {}) {
      if (!isPid(pid)) throw new Error(`live.track：pid 要是正整數（${pid}）`);
      const old = tracked.get(pid);
      tracked.set(pid, { startedAt: Number.isFinite(startedAt) ? startedAt : undefined, value: null, seq: 0, sig: undefined, inflight: 0 });
      if (old?.value) emit(pid, null);
      refresh(pid);
    },
    /** 不發 onChange：呼叫端自己決定不看了。 */
    untrack(pid) { tracked.delete(pid); },
    get(pid) { return tracked.get(pid)?.value ?? null; },
    // 讀的期間 watch 事件又開了一次讀檔（序號遞增、這次作廢）：等到最後那次讀完才回，不回舊值。
    // 只追最新一次（t.last）有沒有被取代，不看 inflight：較舊的讀檔還在途時它大於零，拿它當條件會一直 await 已完成的 t.last 空轉卡死事件迴圈；
    // 較舊的讀檔回來時序號已過期、結果會丟掉，不必等
    async refresh(pid) {
      await refresh(pid);
      for (let done, t = tracked.get(pid); t && t.last !== done; t = tracked.get(pid)) { done = t.last; await done; }
      return tracked.get(pid)?.value ?? null;
    },
    start() {
      if (running) return;
      running = true;
      openWatch();
      timer = timers.setInterval(tick, pollMs);
      timer?.unref?.();
      for (const pid of tracked.keys()) refresh(pid);
    },
    stop() {
      if (!running) return;
      running = false;
      if (timer) timers.clearInterval(timer);
      timer = null;
      try { watcher?.close(); } catch { /* */ }
      watcher = null;
      // 停了就不再保證是新的：有值的發 onChange(null)；追蹤清單保留，再 start 時重讀
      for (const [pid, t] of tracked) { const had = t.value; t.value = null; t.sig = undefined; t.seq++; if (had) emit(pid, null); }
    },
  };
}
