// 監看中樞（T-036 S2，從 index.js 原樣搬出，行為不變）：各 agent 對話存檔的 fs.watch（storeWatchers）、claude 家裡的
// handoff／tech-kb 監看（homeWatchers）、lives 啟停、asks/ 合併通知、CC_DEV 前端 reload、changed() 節流、index.trustMs 切換。
// 工廠函式注入：不能 import index.js（循環）；terms 在 TermManager 建好之後才用 attachTerms 補上（啟動順序不變）。
import nodeFs from 'node:fs';
import { ASK_DIR, clearStale as clearStaleAsks } from '../core/grill.js';

/**
 * deps：index（ConversationIndex）、agents、settings、broadcast（函式）、registry、activeStores、lives（Map）、quota、rebuildIndex、
 * fs（預設 node:fs，測試可注入假 watch）。
 * 回傳 { storeWatch: { sync, syncHome, close }, attachTerms(terms), watchAsks(), watchWeb(dir), watchers }
 */
export function createWatchHub(deps) {
  const { index, agents, settings, broadcast, registry, activeStores, lives = new Map(), quota, rebuildIndex } = deps;
  const fs = deps.fs || nodeFs;
  let terms = null;
  const attachTerms = (t) => { terms = t; };
  const kbOn = async () => registry.active(await settings.get(), 'knowledge');

  // 節流：活躍對話每則訊息都會寫檔
  let changeT = null, lastChange = 0;
  const changed = () => {
    if (changeT) return;
    const wait = Math.max(0, 2500 - (Date.now() - lastChange));
    changeT = setTimeout(() => { changeT = null; lastChange = Date.now(); broadcast({ t: 'changed', what: 'conversations' }); }, wait);
  };
  const watchers = [];
  // 各 agent 的對話存檔（SessionStore.roots()）：清單重掃＋偵測 agent 自行換到新 session（f 是 root 底下的相對路徑）
  // store 的方法出錯只記 log（每個 store 記一次）：fs.watch 回呼裡拋出去是 uncaughtException，cc web（純 Node）會整個結束（#90）
  const storeWarned = new Set();
  const storeWarn = (store, e) => { if (!storeWarned.has(store)) { storeWarned.add(store); console.warn(`[cc] ${store.agent} 的 SessionStore 出錯（監看照常）：`, e?.message || e); } };
  const rootsOf = (store) => { try { return store.roots(); } catch (e) { storeWarn(store, e); return []; } };
  // 只監看「已啟用」agent 的 store（activeStores，#83）：設定改了（啟用／停用 agent、改指令路徑）、綁到新 session 時 storeWatch.sync() 重算——
  // 以「store＋資料夾」比對，沒變的 watcher 不動（claude 的監看不會因為存設定而中斷）；停用的關掉；當時不存在的資料夾下次 sync 再試。
  // fs.watch 的 'error'（資料夾被刪、權限）：關掉並忘掉那一個，不讓行程崩，下次 sync 重建
  const storeWatchers = new Map(); // `${agent}\0${dir}` → { store, w }
  let storeWatchQ = Promise.resolve(), storeWatchOff = false;
  const watchRoot = (store, r, k) => {
    const w = fs.watch(r.dir, { recursive: !!r.recursive }, (ev, f) => {
      let hit = true, sid = null;
      try { hit = !f || r.match.test(f); sid = f ? store.sessionIdOf(f) : null; } catch (e) { storeWarn(store, e); }
      if (hit) { index.touch(); changed(); }
      if (hit && r.resync) resyncSoon(); // 對照表變了（gemini 的 projects.json：新專案）：重算監看，新專案的資料夾才會被監看（#87）
      if (sid) terms.noteFileChange(sid, store.agent);
      if (sid && store.agent === 'claude') quota.poke(); // claude 在跑：token 過期時可以再讀一次（它可能剛刷新）
    });
    w.on('error', (e) => {
      storeWarn(store, e);
      try { w.close(); } catch { /* */ }
      if (storeWatchers.get(k)?.w === w) storeWatchers.delete(k);
      index.trustMs = storeWatchers.size ? 10000 : 1500;
      index.touch();
    });
    return w;
  };
  // claude 的家裡不屬於存檔的監看（R13）：handoff/（接續與待辦）、tech-kb/（知識庫）只在 claude 啟用且那包插件開著時監看。
  // 隨 storeWatch.sync 一起照設定開關（存設定、切插件開關都會 sync）；不進 storeWatchers（index.trustMs 看那邊的數量）。目錄不存在＝下次 sync 再試
  const homeWatchers = new Map(); // 'handoff'｜'techKb' → watcher
  const claudeHome = () => agents.get('claude').home;
  const HOME_WATCH = {
    handoff: { plugin: 'handoff', open: () => fs.watch(claudeHome().handoff, { recursive: true }, (ev, f) => { if (!f || /\.jsonl$|\.md$/i.test(f)) { index.touch(); changed(); } }) },
    techKb: { plugin: 'knowledge', open: () => fs.watch(claudeHome().techKb, async (ev, f) => { if (f && /\.md$/i.test(f) && f !== 'INDEX.md' && (await kbOn())) { rebuildIndex().catch(() => {}); broadcast({ t: 'changed', what: 'knowledge' }); } }) },
  };
  const syncHomeWatch = (se) => {
    for (const [k, x] of Object.entries(HOME_WATCH)) {
      const want = registry.active(se, x.plugin), w = homeWatchers.get(k);
      if (!want && w) { try { w.close(); } catch { /* */ } homeWatchers.delete(k); }
      if (want && !w) {
        try {
          const nw = x.open();
          nw.on('error', () => { try { nw.close(); } catch { /* */ } if (homeWatchers.get(k) === nw) homeWatchers.delete(k); }); // 資料夾被刪：忘掉它，下次 sync 重建
          homeWatchers.set(k, nw);
        } catch { /* 目錄不存在 */ }
      }
    }
  };
  const storeWatch = {
    // 照目前設定開／關監看。不拋錯；排隊執行（連續存設定不交錯）
    sync: () => (storeWatchQ = storeWatchQ.then(async () => {
      if (storeWatchOff) return;
      let se; try { se = await settings.get(); } catch (e) { console.warn('[cc] 讀不到設定，存檔監看維持原狀：', e?.message || e); return; } // 不知道誰啟用：不新開、也不拆掉現有的
      if (storeWatchOff) return; // 等設定的期間已經 close（shutdown）：不再開任何監看
      syncHomeWatch(se);
      for (const [id, l] of lives) { if (agents.isEnabled(se, id) && (!l.setting || se[l.setting] === true)) l.watch.start(); else l.watch.stop(); } // stop：有值的終端收到 live:null（codex 同時斷線）
      const want = new Map(), active = activeStores(se);
      terms.dropNewSessionWatches(active); // 停用的 agent：開著的分頁也不再為了綁定去讀它的存檔
      for (const store of active) for (const r of rootsOf(store)) want.set(`${store.agent}\0${r.dir}`, { store, r });
      for (const [k, x] of storeWatchers) if (!want.has(k)) { try { x.w.close(); } catch { /* */ } storeWatchers.delete(k); }
      for (const [k, { store, r }] of want) {
        if (storeWatchers.has(k)) continue;
        try { storeWatchers.set(k, { store, w: watchRoot(store, r, k) }); } catch { /* 目錄不存在：下次 sync 再試 */ }
      }
      // 有監看：快照只在被 touch 時重掃，10 秒上限接住歸檔區等沒監看到的外部異動（一個都沒有時回到預設）
      index.trustMs = storeWatchers.size ? 10000 : 1500;
    }).catch((e) => console.warn('[cc] 存檔監看重建失敗：', e?.message || e))),
    // 只重算 claude 的家裡的 handoff／tech-kb 監看（插件開關改了）：不動存檔監看（#93：不相干的存檔不重建 store 的 watcher）
    syncHome: () => (storeWatchQ = storeWatchQ.then(async () => {
      if (storeWatchOff) return;
      let se; try { se = await settings.get(); } catch { return; }
      syncHomeWatch(se);
    }).catch((e) => console.warn('[cc] handoff／tech-kb 監看重建失敗：', e?.message || e))),
    close() {
      storeWatchOff = true;
      for (const w of watchers) { try { w.close(); } catch { /* */ } }
      for (const l of lives.values()) l.watch.stop();
      for (const x of resyncT) clearTimeout(x); resyncT = [];
      for (const x of storeWatchers.values()) { try { x.w.close(); } catch { /* */ } } storeWatchers.clear();
      for (const w of homeWatchers.values()) { try { w.close(); } catch { /* */ } } homeWatchers.clear();
    },
  };
  // root 標了 resync 的檔變了：馬上 sync 一次，2 秒後再一次（agent 可能先寫對照表、後建資料夾；不存在的資料夾 sync 會跳過）
  let resyncT = [];
  const resyncSoon = () => { if (resyncT.length) return; resyncT = [300, 2000].map((ms) => { const x = setTimeout(() => { resyncT = resyncT.filter((y) => y !== x); storeWatch.sync(); }, ms); x.unref?.(); return x; }); };

  // 一次問完：Claude 寫進 asks/<終端 id>.json → 通知前端開面板（寫檔可能分好幾次，合併成一次）
  const watchAsks = async () => {
    await clearStaleAsks();
    try {
      fs.mkdirSync(ASK_DIR, { recursive: true });
      let askT = null;
      watchers.push(fs.watch(ASK_DIR, (ev, f) => { if (!f || /\.json$/i.test(f)) { clearTimeout(askT); askT = setTimeout(() => broadcast({ t: 'grill' }), 300); } }));
    } catch { /* */ }
  };
  // CC_DEV：前端檔一變就叫頁面重載
  const watchWeb = (webDir) => {
    if (!process.env.CC_DEV) return;
    let t = null;
    try { watchers.push(fs.watch(webDir, { recursive: true }, () => { clearTimeout(t); t = setTimeout(() => broadcast({ t: 'reload' }), 150); })); } catch { /* */ }
  };

  return { storeWatch, attachTerms, watchAsks, watchWeb, watchers };
}
