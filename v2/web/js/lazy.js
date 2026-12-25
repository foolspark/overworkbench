// 延後載入的面板（T-013，名單與規則在 lazy-map.js）：app.js 與首屏模組共用同一組載入器，同一個面板只載一次
import { createLazy, LAZY_PANELS } from './lazy-map.js';
import { toast } from './util.js';

export const panels = Object.fromEntries(Object.entries(LAZY_PANELS).map(([k, p]) => [k, createLazy(() => import(p))]));

/** 載入面板後呼叫它的 fn（同名包裝用）；載不到就 toast，下次再點會重試 */
export const lazyCall = (k, fn, ...args) => panels[k].load().then((m) => m[fn](...args), (e) => { toast(`載入失敗，請再試一次：${e?.message || e}`, { err: true }); });
