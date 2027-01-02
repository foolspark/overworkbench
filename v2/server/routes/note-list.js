// 這筆對話目前的相關筆記清單（含移除、改名）：notes 路由（features/notes）與檢視頁（routes/view.js）共用。
// T-038 S4：原本在 notes.js，view.js 也 import；notes.js 搬進 features/notes 後抽到這裡，核心路由不 import features/。
import path from 'node:path';
import { buildNotes, touchesOf, keyOf } from '../../core/notes.js';
import { state, settings } from '../../core/settings.js';
import * as agents from '../../core/agents/index.js';

// 資訊欄其他區塊已顯示的不重複列：接續報告（handoff 檔）；ISSUES.md 在 core/notes.js 排除，相關知識在前端排除
const HANDOFF_KEY = keyOf(agents.get('claude').home.handoff) + path.sep; // handoff 檔在 claude 的家（#89）

export const agentOfConv = (c) => (c && c.agent) || agents.LEGACY_AGENT;
// 存檔怎麼解析看對話的 agent：claude＝core/notes.js 的 jsonl 解析；其他＝它 store 的 noteTouches（codex、gemini）；都沒有＝空清單。
// 對話的 agent 沒啟用＝空清單（沒啟用的 agent 的存檔一律不碰；路由另外回 unsupported）
export async function listNotes(c) {
  const id = agentOfConv(c);
  if (!agents.isEnabled(await settings.get(), id)) return [];
  const collector = id === 'claude' ? undefined : agents.get(id)?.store?.noteTouches;
  if (id !== 'claude' && typeof collector !== 'function') return [];
  const n = (await state.get()).notes[c.id] || {};
  return buildNotes(await touchesOf(c.file, c.projectCwd || c.cwd, collector), n).filter((x) => !x.key.startsWith(HANDOFF_KEY));
}
