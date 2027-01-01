// 前端面板延後載入的純邏輯（T-013 R9、D12；不碰 DOM，node 測試直接載入）。
// 側欄與終端以外的面板用到才動態 import：首屏少載這些模組與它們的相依；前端照樣不打包、存檔後 Ctrl+R 生效。

// 延後載入名單（相對於 v2/web/js/）。要改回靜態 import：把這裡拿掉、在 app.js 改回 import { … } from 同一個路徑
export const LAZY_PANELS = Object.freeze({
  settings: './ui/settings.js',
  spec: './ui/spec.js',
  vibe: './ui/vibe.js',
  grillrun: './ui/grillrun.js',
  feedback: './ui/feedback.js',
  knowledge: './ui/knowledge.js',
  triage: './ui/triage.js', // T-031 盤點面板（待辦標題列、側欄專案右鍵）
  codeql: './ui/codeql.js', // CC-149 修正清單（Ctrl+K、側欄專案右鍵）
});

/** loader 只在需要時呼叫一次：同時的 load() 共用同一個 promise；失敗不記住（下次 load 重試）；peek() 同步回已載入的模組或 undefined */
export function createLazy(loader) {
  let mod, pending = null;
  return {
    load() {
      if (mod !== undefined) return Promise.resolve(mod);
      if (!pending) pending = Promise.resolve().then(loader).then((m) => { mod = m; pending = null; return m; }, (e) => { pending = null; throw e; });
      return pending;
    },
    peek: () => mod,
  };
}

/** applyPlugins 要載哪些執行紀錄（頂列按鈕狀態與 ws 事件）：boot 期間（對話清單畫出前）一律不載，之後開著的才載 */
export const runsToLoad = ({ booting, grill, spec }) => (booting ? [] : [grill && 'grill', spec && 'spec'].filter(Boolean));
