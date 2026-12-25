// T-026（CC-73）詳細接續的前端入口（handoff 插件，docs/AI/handoff-full.md）：
// 側欄右鍵與 CC-72 過期小卡的「用詳細接續開新對話」（handoff.more-fullnew）：跑 job 寫 <id>-brief.md（壓縮過用壓縮摘要，否則擷取的事實；不叫模型、零注入），
// 寫完開新對話。CC-82 拿掉了側欄的自動詳細接續開關。這支是首屏模組（sidebar 用到），不 import 延後載入的面板。
import { toast } from '../util.js';
import { api, bus } from '../api.js';
import { plug } from '../store.js';
import { startConversation } from '../tabs.js';
import { registerHintAction } from './cachehint.js';
import { newPrefill, FULLNEW_HINT } from '../fullho-map.js';
import { LEGACY_AGENT } from '../agents-map.js';

const CLAUDE = { agent: 'claude' }; // 插件 API 報那筆對話的 agent（不是作用中分頁的）
const isClaude = (c) => (c?.agent || LEGACY_AGENT) === 'claude';
const newOn = (c) => isClaude(c) && plug.on('handoff.more-fullnew', 'claude');

/** 右鍵選單項目（sidebar 的 convMenu 呼叫）；不適用回 null */
export const fullNewMenuItem = (c) => (c && c.state === 'recent' && newOn(c) ? { icon: FULLNEW_HINT.icon, label: FULLNEW_HINT.label, fn: () => newFromHandoff(c) } : null);

// 等背景 job 結束（WS job 事件）；回最後的 job
function waitJob(id) {
  return new Promise((resolve) => {
    const off = bus.on('ws:job', ({ job }) => { if (job.id === id && job.status !== 'running') { off(); resolve(job); } });
  });
}

/** R6：以詳細接續開新對話。回 true＝開了新分頁 */
export async function newFromHandoff(c) {
  const r = await api.post(`/api/handoff/${c.id}/brief`, {}, CLAUDE);
  if (!r.ok) { toast(r.error || '無法產生詳細接續', { err: true }); return false; }
  toast('整理詳細接續中…');
  const job = r.job.status === 'running' ? await waitJob(r.job.id) : r.job;
  if (job.status !== 'done') { toast(job.status === 'cancelled' ? '已取消詳細接續' : `詳細接續失敗：${job.error || ''}`, { err: job.status !== 'cancelled' }); return false; }
  const t = await startConversation({ cwd: c.cwd || c.projectCwd || 'last', agent: 'claude', prefill: newPrefill({ oldId: c.id, paths: [job.result.path] }) });
  return !!t;
}

export function wireHandoffFull() {
  registerHintAction({ ...FULLNEW_HINT, when: ({ conv }) => newOn(conv), run: ({ conv }) => newFromHandoff(conv) });
}
