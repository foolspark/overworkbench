// 工作台自己的對話中繼資料 cc-client/convmeta.json（T-002 R10／R12，#85；細節在 docs/AI/agents-session.md「convmeta」）。
//   key＝`<agent>:<sessionId>`，值＝{ title?, color?, native? }
//   title   App 給的標題（非 claude 的改名、AI 命名）。claude 的改名照舊 append 進 jsonl，不寫這裡
//   color   分頁顏色（所有 agent），App 的值永遠是顯示依據；'default'＝明確設成不標示
//   native  上次同步時 agent 自己存檔裡的顏色（claude jsonl 的 /color）；mark＝那時最後一行 /color 輸出是哪一筆（uuid／timestamp）。
//           之後讀到「新的」/color 輸出（mark 變了）＝使用者在終端換了色，回寫 color
// 清單快照的 title／color 由這裡疊上去（conversations.scanAll）；沒有紀錄的對話一律沿用存檔的值（舊對話顯示不變，AC2.2）。
// 只經 core/store.js 的 Store（原子寫入＋序列化＋.bak）。key 與值讀進來、寫出去都驗證，查表一律 Object.hasOwn。
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { Store } from './store.js';
import { AGENT_ID_RE } from './agents/gate.js';

export const CONVMETA_FILE = path.join(DATA_DIR, 'convmeta.json');
// 顏色名稱沿用 Claude 的 /color 那一組（前端 store.js 的 CONV_COLORS 是同一組，測試比對）；'default'＝不標示
export const COLOR_NAMES = Object.freeze(['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan']);
const COLOR_VALUES = new Set([...COLOR_NAMES, 'default']);
export const isColor = (c) => typeof c === 'string' && COLOR_VALUES.has(c);
const NATIVE_RE = /^[A-Za-z-]{1,24}$/; // agent 自己存檔裡的顏色名稱（claude jsonl 的 /color 輸出，見 agents/claude/jsonl.js 的 colorCmdOf）
const MARK_RE = /^[\w:.+-]{1,64}$/; // /color 輸出那一行的 uuid 或 ISO timestamp
const markOk = (m) => m === null || (typeof m === 'string' && MARK_RE.test(m));
const SESSION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i; // 三家的 session id 都是 UUID（spec D9）
export const TITLE_MAX = 90;
export const MAX_ITEMS = 5000; // 超過就丟最舊的（最近改過的排在最後）
export const cleanTitle = (t) => (typeof t === 'string' ? t.replace(/[\r\n]+/g, ' ').trim().slice(0, TITLE_MAX) : '');

/** `<agent>:<sessionId>`；任一半不合格 → null（不寫、不查）。 */
export function keyOf(agent, sessionId) {
  if (typeof agent !== 'string' || !AGENT_ID_RE.test(agent)) return null;
  if (typeof sessionId !== 'string' || !SESSION_RE.test(sessionId)) return null;
  return `${agent}:${sessionId}`;
}
const keyOk = (k) => { const i = k.indexOf(':'); return i > 0 && keyOf(k.slice(0, i), k.slice(i + 1)) === k; };

function normalizeEntry(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  const out = {};
  const t = cleanTitle(e.title); if (t) out.title = t;
  if (isColor(e.color)) {
    out.color = e.color;
    if (e.native === null || (typeof e.native === 'string' && NATIVE_RE.test(e.native))) { // 沒有＝還沒記下基準（下次掃描補上）
      out.native = e.native;
      if (markOk(e.mark)) out.mark = e.mark;
      if (e.cmd === true) out.cmd = true; // 基準來自 /color 指令輸出（不是 agent-color）
    }
  }
  return out.title || out.color ? out : null;
}
export function normalizeConvMeta(raw) {
  const src = raw && typeof raw === 'object' && raw.items && typeof raw.items === 'object' && !Array.isArray(raw.items) ? raw.items : {};
  const items = {};
  const keys = Object.keys(src).filter(keyOk);
  for (const k of keys.slice(-MAX_ITEMS)) { const e = normalizeEntry(src[k]); if (e) items[k] = e; }
  return { v: 1, items };
}
// 這次讀到的是不是「新的」/color 指令輸出（相對於基準 e）：
// 兩邊都有 mark → 比 mark；基準是指令輸出卻沒有 mark（舊清單快取解析的）或這次沒有 mark → 比顏色值；
// 基準不是指令輸出（只有 agent-color 或沒有顏色）→ 有 mark 的指令輸出一定是之後才出現的
export function isNewColorCmd(e, base) {
  if (!base.cmd) return false;
  const byMark = base.mark && (e.mark || !e.cmd);
  return byMark ? base.mark !== e.mark : base.native !== e.native;
}
const own = (items, k) => (k && Object.hasOwn(items, k) ? items[k] : null);
// 改過的移到最後（MAX_ITEMS 丟最舊的時以它為準）
function put(items, k, e) { delete items[k]; if (e) items[k] = e; }

/** file 可注入（測試）。同一個檔請只建一個（記憶體為真相）。 */
export function createConvMeta({ file = CONVMETA_FILE } = {}) {
  const store = new Store(file, normalizeConvMeta);
  const native = new Map(); // key → { color, mark }：最近一次掃描讀到的 agent 自己的顏色（只在記憶體）：setColor 拿來當回寫的基準
  return {
    file,
    async get(agent, id) { const e = own((await store.get()).items, keyOf(agent, id)); return e ? { ...e } : null; },
    async all() { return structuredClone((await store.get()).items); },

    /** App 給的標題（非 claude 的改名、AI 命名）。title 經 cleanTitle，空的拋錯 */
    async setTitle(agent, id, title) {
      const k = keyOf(agent, id); if (!k) throw new Error('對話 id 格式不對');
      const t = cleanTitle(title); if (!t) throw new Error('標題不可空白');
      await store.update((d) => { put(d.items, k, { ...own(d.items, k), title: t }); });
      return t;
    },

    /** 分頁顏色（白名單；'default'＝不標示）。native 基準取最近一次掃描讀到的值，沒有就留給下次掃描補 */
    async setColor(agent, id, color) {
      const k = keyOf(agent, id); if (!k) throw new Error('對話 id 格式不對');
      if (!isColor(color)) throw new Error('不認得的顏色');
      await store.update((d) => {
        const e = { ...own(d.items, k), color };
        delete e.native; delete e.mark; delete e.cmd;
        if (native.has(k)) Object.assign(e, native.get(k));
        put(d.items, k, e);
      });
      return color;
    },

    /**
     * scanAll 呼叫：list 是這次掃描的記錄副本（就地改）；marks＝Map(記錄 → 最後一行 /color 輸出的 mark)，store 有給才有。
     * 1) 回寫（jsonl → App，單向）：有 convmeta 顏色的對話，讀到「新的」/color 指令輸出（colorSrc 'cmd'，mark 與基準不同；
     *    基準是指令輸出卻沒有 mark＝舊清單快取解析的，退回比顏色值；基準不是指令輸出＝之後出現的任何 /color 輸出都是新的）→ color 換成它（不在白名單＝拿掉 color，退回存檔的值）。
     *    其他變化（只有 agent-color 變、還沒記基準）只更新基準。沒有 convmeta 顏色的對話不寫（顯示本來就沿用存檔，不把舊對話灌進來）。
     * 2) 疊上 title／color（titleSource／colorSrc＝'app'）。沒有紀錄的記錄一個欄位都不動。
     */
    async apply(list, marks = null) {
      let items = (await store.get()).items;
      const changes = [];
      for (const s of list) {
        const k = keyOf(s.agent, s.id); if (!k) continue;
        const nat = typeof s.color === 'string' && NATIVE_RE.test(s.color) ? s.color : null;
        const m = marks?.get(s); const mark = markOk(m) && m ? m : null;
        const cmd = s.colorSrc === 'cmd' ? true : undefined;
        const base = { native: nat, mark, cmd };
        native.set(k, base);
        const e = own(items, k);
        if (!e || !e.color) continue;
        if (e.native === undefined) { changes.push([k, base]); continue; }
        if (e.native === nat && (e.mark ?? null) === mark && e.cmd === cmd) continue;
        if (!isNewColorCmd(e, base)) changes.push([k, base]);
        else changes.push([k, isColor(nat) ? { color: nat, ...base } : { color: undefined, native: undefined, mark: undefined, cmd: undefined }]);
      }
      if (changes.length) {
        try {
          items = (await store.update((d) => {
            for (const [k, ch] of changes) {
              const e = own(d.items, k); if (!e) continue;
              const next = { ...e, ...ch };
              for (const f of Object.keys(ch)) if (ch[f] === undefined) delete next[f];
              d.items[k] = next; // 回寫不改順序
            }
          })).items;
        } catch (err) { console.warn('[cc] convmeta 回寫失敗：', err?.message || err); }
      }
      for (const s of list) {
        const e = own(items, keyOf(s.agent, s.id)); if (!e) continue;
        if (e.title) { s.title = e.title; s.titleSource = 'app'; }
        if (e.color) { s.color = e.color; s.colorSrc = 'app'; }
      }
      return list;
    },
  };
}

export const convmeta = createConvMeta();
