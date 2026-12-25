// AI 命名（T-002 AC5.6，#85）：對話文字一律經該對話 agent 的 SessionStore 的 messages() 取得，背景 job 跑 claude -p（core/claude.js 的 genTitle），
// 結果經 conversations.rename 寫回（claude＝append 進 jsonl、其他 agent＝工作台的 convmeta.json），所有 agent 共用、不注入對話。
// 自動命名只對「這個行程裡剛綁到存檔的新對話」（rebind reason 'bind'）、而且標題存在 convmeta 的 agent（store 沒有 rename；claude 自己會寫 ai-title）：
// 第一回合結束後跑一次（模型＝執行那個 agent 的 toolModel，#116），使用者先改過名就不跑；失敗不重試。不會對既有的對話（例 codex 的整個 sessions/）批次命名。
import { genTitle } from './claude.js';
import { storeOf, rename } from './conversations.js';
import { convmeta } from './convmeta.js';
import { settings } from './settings.js';
import { isEnabled } from './agents/index.js';
import { noteLabel, noteResult, pickRunner } from './bgjobs.js';

const clean = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };

/** messages() 的結果 → 「使用者：…／助理：…」摘錄（每則 800 字、總長約 maxChars）。 */
export function excerptOf(msgs, maxChars = 6000) {
  const parts = []; let total = 0;
  for (const m of Array.isArray(msgs) ? msgs : []) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    const t = clean(m.text, 800); if (!t) continue;
    parts.push((m.role === 'user' ? '使用者：' : '助理：') + t); total += t.length;
    if (total > maxChars) break;
  }
  return parts.join('\n');
}

export async function titleExcerpt(c) { return excerptOf(await storeOf(c).messages(c.file, '')); }

/**
 * 背景 job：命名一筆對話。excerpt 先由呼叫端取好（取不到要同步回錯）。auto＝自動命名：寫入前再查一次 convmeta，使用者已改名就不寫。
 * gen／meta 可注入（測試）。
 */
// 模型由 core/bgjobs.js 依 tier 取執行那個 agent 的設定（D23）：右鍵＝title 的 fast（fastModel）、自動命名＝tier:'main'（toolModel，AC5.6）。
// note：pickRunner 的「由 X 執行（Y 不支援這項）」（有退路時才有；接在標籤後、寫進結果）。呼叫端先確定有 runner 做得到（bgjobs.js 的 pickRunner）
export function startTitleJob({ jobs, conv: c, excerpt, changed, auto = false, note = null, gen = genTitle, meta = convmeta }) {
  return jobs.start({ kind: auto ? 'autoname' : 'autotitle', label: noteLabel(`AI 命名：${c.title || c.id}`, note), key: 'autotitle:' + c.id }, async ({ signal }) => {
    const t = await gen(excerpt, auto ? { signal, tier: 'main' } : { signal });
    if (auto) {
      if (!isEnabled(await settings.get(), c.agent)) return noteResult({ title: null, skipped: true, auto }, note);
      const store = storeOf(c);
      if ((await meta.get(c.agent, c.id))?.title || (typeof store.titles === 'function' && (await store.titles()).has(c.id))) return noteResult({ title: null, skipped: true, auto }, note);
    }
    const title = await rename(c, t, { meta });
    changed();
    return noteResult({ title, auto }, note);
  });
}

/** 自動命名開 job（server/index.js 的 autoNamer 用）：se＝當下設定；設定關掉自動命名（autoTitle:false）、或沒有 runner 做得到（零啟用、claude 關閉且沒有別的 runner）就不開、回 null，不報錯（AC9.5） */
export function startAutoTitle({ se, ...o }) {
  if (se?.autoTitle === false) return null;
  const p = pickRunner('title', se);
  return p ? startTitleJob({ ...o, auto: true, note: p.note }) : null;
}

/** 標題存在 convmeta 的 agent（store 沒有原生 rename）才自動命名 */
export const autoNameable = (c) => { try { return typeof storeOf(c).rename !== 'function'; } catch { return false; } };

// 第一回合結束了沒：store 給了 turnEndTs 欄位（codex 的 task_complete）就等它；沒有這個訊號的存檔（舊版 codex、別的 agent）
// 退回「有助理回覆、而且之後 QUIET_MS 沒有新回覆」
const QUIET_MS = 2 * 60 * 1000;
export function turnDone(c, now = Date.now()) {
  if (c.turnEndTs) return true;
  return !!c.replyTs && now - (Date.parse(c.replyTs) || now) > QUIET_MS;
}
const MISS_MAX = 15; // 快照裡連續查不到這麼多次就放棄（綁定後停用 agent、檔被刪）：findConv 查不到會強制重掃，不可一直查

/**
 * 自動命名的觸發：watch(sessionId) 登記剛綁定的新對話，之後每 pollMs 查一次快照，第一回合結束（turnDone）就開 job。
 * 過了 ttlMs 還沒結束、或連續 MISS_MAX 次查不到就放棄。findConv 是 ctx 的快照查詢；start(c, excerpt) 開 job。
 */
export function createAutoNamer({ findConv, start, meta = convmeta, pollMs = 2000, ttlMs = 6 * 3600 * 1000, now = Date.now } = {}) {
  const pending = new Map(); // sessionId → 登記時間
  const misses = new Map();
  let timer = null, busy = false;
  const stop = () => { clearInterval(timer); timer = null; };
  async function tick() {
    if (busy) return; busy = true;
    try {
      for (const [id, since] of [...pending]) {
        let c = null; try { c = await findConv(id); } catch { /* 下次再查 */ }
        if (!c) { const n = (misses.get(id) || 0) + 1; misses.set(id, n); if (n >= MISS_MAX || now() - since > ttlMs) { pending.delete(id); misses.delete(id); } continue; }
        misses.delete(id);
        if (!autoNameable(c) || c.titleSource === 'native') { pending.delete(id); continue; }
        if (!turnDone(c, now())) { if (now() - since > ttlMs) pending.delete(id); continue; }
        pending.delete(id);
        try {
          if ((await meta.get(c.agent, c.id))?.title) continue; // 已經改過名
          const ex = await titleExcerpt(c);
          if (ex) await start(c, ex);
        } catch (e) { console.warn('[cc] 自動命名沒有開始：', e?.message || e); }
      }
    } finally { busy = false; if (!pending.size) stop(); }
  }
  return {
    pending,
    tick,
    watch(id) {
      if (!id || pending.has(id)) return;
      pending.set(id, now());
      if (!timer) { timer = setInterval(tick, pollMs); timer.unref?.(); }
    },
    close() { pending.clear(); misses.clear(); stop(); },
  };
}
