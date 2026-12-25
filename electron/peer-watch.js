// 切換電腦後對方離線（#70）：顯示中的遠端畫面存活偵測。不引用 electron，node 測試直接載入。
// 頁面已經載入完才斷線時 did-fail-load／render-process-gone 都不會發生；對方關機時封包石沉大海，
// 頁面裡的 fetch 與 WS 要等很久才失敗，畫面（含切換電腦選單）就卡在那裡。所以由主行程定期探測，
// 連續失敗達上限就呼叫 onDown（main.js 收掉那層、回本機並說明）。
// 只看顯示中的那一台：藏起來的畫面下次顯示時 watch(own, { recheck: true }) 立刻探一次，而且還沒探到活著之前一次失敗就算離線
// （藏著的期間沒人看，可能早就關機了；新建的畫面不用：第一次探測跟頁面載入搶頻寬，載入失敗本來就有 did-fail-load）。

export const PEER_WATCH = Object.freeze({ intervalMs: 5000, timeoutMs: 4000, failLimit: 2 });

/**
 * probe(own, signal) → Promise：resolve 成 truthy＝連得上；reject、falsy、逾時都算失敗（逾時會 abort signal，但不靠 probe 理它）。
 * onDown(own)：判定離線，只呼叫一次，之後停止探測（target 變 null）。
 */
export function createPeerWatch({ probe, onDown, intervalMs = PEER_WATCH.intervalMs, timeoutMs = PEER_WATCH.timeoutMs, failLimit = PEER_WATCH.failLimit, timers = globalThis }) {
  let target = null, fails = 0, gen = 0, timer = null, strict = false;
  const clear = () => { if (timer) { timers.clearTimeout(timer); timer = null; } };
  const schedule = (ms) => { clear(); timer = timers.setTimeout(tick, ms); };

  async function tick() {
    timer = null;
    const own = target, my = ++gen;
    if (!own) return;
    const ac = new AbortController();
    let to = null;
    const timeout = new Promise((r) => { to = timers.setTimeout(() => { ac.abort(); r(false); }, timeoutMs); });
    let ok = false;
    try { ok = !!(await Promise.race([Promise.resolve().then(() => probe(own, ac.signal)), timeout])); } catch { ok = false; }
    timers.clearTimeout(to);
    if (my !== gen || own !== target) return; // 換了電腦、回了本機或 reset：這次結果作廢
    fails = ok ? 0 : fails + 1;
    if (ok) strict = false;
    if (fails >= (strict ? 1 : failLimit)) { target = null; fails = 0; strict = false; onDown(own); return; }
    schedule(intervalMs);
  }

  /** 開始看這台（null＝回本機，停止）。同一台重複呼叫不打亂節奏。recheck＝重新顯示藏著的畫面。 */
  function watch(own, { recheck = false } = {}) {
    own = own || null;
    if (own === target) return;
    target = own; fails = 0; gen++; strict = !!own && recheck;
    clear();
    if (own) schedule(0);
  }

  return {
    get target() { return target; },
    watch,
    /** 系統從睡眠醒來：網路還沒接回，先歸零、隔一個間隔再探。 */
    reset() {
      fails = 0; gen++; strict = false;
      clear();
      if (target) schedule(intervalMs);
    },
    stop: () => watch(null),
  };
}
