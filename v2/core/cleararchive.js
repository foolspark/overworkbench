// /clear 後自動歸檔舊對話（設定 archiveAfterClear）。從 server/index.js 的 onRebind 抽出來（T-002 #86）：相依與 sleep 可注入，測試不必真的等 8 秒。
// 稍等再搬：claude 會往舊檔補寫收尾記錄，太早搬會 EBUSY；舊對話又被開回分頁就不搬。
// 存檔唯讀的 agent（caps.lifecycle.archive=false，codex，spec R10）一律不搬：
//   - 終端的 agent 不能歸檔 → 連設定都不讀、不等、不查對話就結束（不碰那個 agent 的家目錄）；
//   - 查到的對話自己的 agent 不能歸檔 → 也不搬（舊對話與終端不同 agent 的保險）。
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DELAYS = [8000, 5000, 5000, 5000]; // 第一次等 8 秒、之後每 5 秒重試，共 4 次（與改動前相同）

/**
 * @param {object} deps
 * @param {() => Promise<{archiveAfterClear?: boolean}>} deps.getSettings
 * @param {(id: string) => any} deps.isLive            這個 session 還開在某個分頁（terms.bySession）
 * @param {(id: string) => Promise<any>} deps.findConv
 * @param {(conv: any) => Promise<any>} deps.archive    conversations.archive
 * @param {(conv: {agent?: string}) => boolean} deps.lifecycleOk  conversations.lifecycleOk
 * @param {() => void} [deps.changed]
 * @returns {(oldId: string|null, agent?: string) => Promise<'skip'|'readonly'|'live'|'gone'|'archived'|'failed'>}
 */
export function createClearArchiver({ getSettings, isLive, findConv, archive, lifecycleOk, changed = () => {}, sleep = realSleep }) {
  return async function onRebind(oldId, agent) {
    if (!oldId) return 'skip'; // null＝新對話第一次綁到存檔（#83），沒有舊對話
    if (agent && !lifecycleOk({ agent })) return 'readonly';
    if (!(await getSettings()).archiveAfterClear) return 'skip';
    for (const ms of DELAYS) {
      await sleep(ms);
      if (isLive(oldId)) return 'live';
      const c = await findConv(oldId);
      if (!c || c.state !== 'recent') return 'gone';
      if (!lifecycleOk(c)) return 'readonly';
      try { await archive(c); changed(); return 'archived'; } catch { /* 下一輪重試 */ }
    }
    return 'failed';
  };
}
