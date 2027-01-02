// 即時狀態追蹤（#145，docs/AI/livestatus.md）：從 index.js 拆出來的 lives／liveTrack／freshLive／liveDrop／pushLive。
// 有 adapter.live 的 agent 終端（非 Terminal）。claude 用 PTY pid 對應 sessions/<pid>.json，
// by:'sessionId' 的（codex）用 thread id，重綁時重新追蹤。監看與 storeWatch.sync 同開關：停用時 stop（不碰那個 agent 的檔，R13）。
// 四欄沒變不推；{t:'live'} 只給接著該終端的前端，重連靠 termInfo 帶回。
// deps：agents（list()）、settings（get()）、detector（check）、binSetting、getTerms()（TermManager 比這裡晚建立，用到時才讀）、toAttached(id, msg)
// relay 寫入前重讀即時狀態最多等多久（freshLive）
export const RELAY_FRESH_MS = 1000;

export function createLiveTracker({ agents, settings, detector, binSetting, getTerms, toAttached }) {
  const lives = new Map(); // agent → { by, setting, watch, keys: key（pid／sessionId）→ 終端 id }
  const pushLive = (id, v) => { const terms = getTerms(); if (terms.setLive(id, v)) toAttached(id, { t: 'live', id, live: terms.get(id)?.live || null }); };
  for (const ad of agents.list()) {
    if (!ad.live) continue;
    const keys = new Map();
    const watch = ad.live.watch({
      onChange: (key, v) => { const id = keys.get(key); if (id) pushLive(id, v); },
      getBin: async () => {
        const se = await settings.get();
        const found = await detector.check(ad, { settingBin: binSetting(se, ad.id) });
        return found.ok ? found.bin : null;
      },
    });
    lives.set(ad.id, { by: ad.live.by || 'pid', setting: ad.live.setting || null, watch, keys }); // setting：要使用者明確打開的（codex：codexLive），沒有＝跟著 agent 啟用
  }
  const liveTrack = (t) => {
    const l = lives.get(t.agent), key = l && t[l.by];
    if (!key || t.kind === 'shell' || !t.alive) return;
    l.keys.set(key, t.id);
    l.watch.track(key, { startedAt: t.startedAt });
  };
  // relay 寫入前當場重讀即時狀態（不只信 watch／輪詢的快取）：讀到的新值經 onChange → setLive 更新 t.live，TermManager.relay 再判斷。
  // 沒有 refresh 的（codex 靠 daemon 推播）照用快取；最多等 RELAY_FRESH_MS，讀檔卡住時不讓傳送掛著。剩下的競態見 docs/AI/relay.md
  const freshLive = async (id) => {
    const t = getTerms().get(id), l = t && lives.get(t.agent), key = l && t[l.by];
    if (!key || !l.watch.refresh) return;
    let timer;
    try { await Promise.race([l.watch.refresh(key), new Promise((r) => { timer = setTimeout(r, RELAY_FRESH_MS); })]); }
    catch { /* 讀不到：沿用快取 */ } finally { clearTimeout(timer); }
  };
  // 終端結束或被關掉：不再追蹤（untrack 不發 onChange，自己清掉並通知）
  const liveDrop = (id) => {
    for (const l of lives.values()) for (const [key, x] of l.keys) if (x === id) { l.keys.delete(key); l.watch.untrack(key); }
    pushLive(id, null);
  };
  return { lives, liveTrack, freshLive, liveDrop, pushLive };
}
