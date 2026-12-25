// 分頁拖出成新視窗（#67）的純邏輯：不碰 DOM、不碰 storage，node 測試直接載入。
// 額外視窗＝網址帶 ?win=extra 的頁面：分頁與版面只存在那個視窗的前端（sessionStorage），不寫回任何伺服器的 app state。

// 對話 id（claude 的 session id 是 uuid）：拼進網址、經 IPC 送給主行程前都要先過這關
export const SESSION_RE = /^[0-9A-Za-z][0-9A-Za-z-]{0,79}$/;

// 終端 id（core/pty.js 的 randomUUID）：分頁拖出／合併時分頁的身分（#135）。對話 id 會因 /clear、continued-in 換掉，也可能沒有（Terminal 分頁、還沒綁定的 codex）
export const TERM_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 網址查詢字串 → { extra, term }。term＝要在這個額外視窗接上的終端 id（格式不對就當沒有）；只有額外視窗才認 term。 */
export function parseWin(search) {
  let q;
  try { q = new URLSearchParams(search || ''); } catch { q = new URLSearchParams(); }
  const extra = q.get('win') === 'extra';
  const term = extra && TERM_RE.test(q.get('term') || '') ? q.get('term') : null;
  return { extra, term };
}

/** 拿掉 term 之後的查詢字串（Ctrl+R 不可以把使用者已經關掉的分頁再接回來）；回傳含開頭的 '?'，空的回 ''。 */
export function withoutTerm(search) {
  const q = new URLSearchParams(search || '');
  q.delete('term');
  const s = q.toString();
  return s ? '?' + s : '';
}

/** 額外視窗的網址查詢字串（主行程開新視窗用；遠端畫面也用同一組參數）。終端 id 不合格式就只開空的額外視窗。 */
export function extraQuery(termId) {
  return TERM_RE.test(String(termId || '')) ? '?win=extra&term=' + encodeURIComponent(termId) : '?win=extra';
}

/** 舊版額外視窗的網址（open＝對話 id）：只給還沒升級的遠端那台電腦的頁面用（主行程的退路，#135）。格式不對就只開空的額外視窗。 */
export function legacyQuery(sessionId) {
  return SESSION_RE.test(String(sessionId || '')) ? '?win=extra&open=' + encodeURIComponent(sessionId) : '?win=extra';
}

/**
 * ws:hello 帶來伺服器上所有活著的終端，這一頁要替哪些建分頁（已經有分頁的照舊，不經這裡）。
 * 額外視窗：只認自己的（mine，存在 sessionStorage）。
 * 主視窗：照舊全部接上（只有一個視窗時行為不變），只跳過拖出去的（hidden）與其他視窗正開著的（foreign）；自己開著的（mine）照接。
 */
export function showTerm(info, { extra = false, mine = new Set(), hidden = new Set(), foreign = new Set() } = {}) {
  if (!info || !info.id) return false;
  if (mine.has(info.id)) return true; // 自己開著的一律接回（同一個對話兩個視窗都開時，主視窗 Ctrl+R 也不掉）
  if (extra) return false;
  return !hidden.has(info.id) && !foreign.has(info.id);
}

const inRect = (r, x, y) => !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

/**
 * 放開分頁時算不算「拖出分頁列」。
 * kind 'drop'：在這個視窗裡放開（document 的 drop 事件）→ 不在分頁列的範圍內就算。
 * kind 'end'：dragend 時沒有任何地方接手（dropEffect 'none'）→ 放開的位置在視窗外才算（拖到視窗外放開不會有 drop 事件）；
 *             在視窗內按 Esc 取消也是 'none'，但位置在視窗內，不算。
 * 位置：client（相對頁面）與 screen（相對螢幕，對照 win＝視窗外框）任一個在外面就算在視窗外（有些平台 dragend 的 client 座標不可靠）。
 */
export function tabDropOut({ kind, x, y, bar, dropEffect, view, sx, sy, win } = {}) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  if (kind === 'drop') return !inRect(bar, x, y);
  if (kind !== 'end' || dropEffect !== 'none') return false;
  const outView = !!view && (x < 0 || y < 0 || x > view.w || y > view.h);
  const outWin = !!win && Number.isFinite(sx) && Number.isFinite(sy) && !inRect({ left: win.x, top: win.y, right: win.x + win.w, bottom: win.y + win.h }, sx, sy);
  return outView || outWin;
}

/** 額外視窗的分頁清單（存 sessionStorage 的形狀）：[{ id, sessionId }] → 正規化，丟掉壞資料、去重、最多 50 筆。 */
export function normalizeWinTabs(v) {
  if (!Array.isArray(v)) return [];
  const seen = new Set(); const out = [];
  for (const t of v) {
    if (!t || typeof t.id !== 'string' || !t.id || t.id.length > 80 || seen.has(t.id)) continue;
    seen.add(t.id);
    out.push({ id: t.id, sessionId: typeof t.sessionId === 'string' && SESSION_RE.test(t.sessionId) ? t.sessionId : null });
    if (out.length >= 50) break;
  }
  return out;
}

/**
 * 主行程用：其他「額外視窗」正開著、跟 self 接同一台工作台（key：本機 'local'／遠端畫面那台電腦的 origin）的終端 id。
 * reports＝[{ who, key, extra, ids }]，who＝回報的那一頁（webContents）。主視窗的 ws:hello 靠它跳過別的視窗的分頁。
 */
export function foreignTerms(reports, self, key) {
  const out = new Set();
  for (const r of reports || []) if (r && r.who !== self && r.extra && r.key === key) for (const id of r.ids || []) out.add(id);
  return [...out];
}

/** 主行程用：preload 送來的終端 id 清單 → 只留字串、最長 80 字、最多 200 筆（遠端畫面是另一台電腦的頁面，不信任內容） */
export const cleanIds = (ids) => (Array.isArray(ids) ? ids.filter((x) => typeof x === 'string' && x && x.length <= 80).slice(0, 200) : []);

/**
 * 分頁拖回另一個視窗的分頁列（合併）時，放開位置對應的插入點：rects＝目標視窗分頁列上各分頁的 { left, width }（依順序），
 * x＝游標的 clientX。回傳 0..rects.length（＝插在第幾個分頁前面；rects.length＝排到最後）。與分頁列內換順序同一個判準：過了分頁中線就算後面。
 */
export function insertSlot(rects, x) {
  const list = Array.isArray(rects) ? rects : [];
  if (!Number.isFinite(x)) return list.length;
  for (let i = 0; i < list.length; i++) if (x < list[i].left + list[i].width / 2) return i;
  return list.length;
}

/**
 * 主行程用：分頁拖到另一個視窗的分頁列合併回去（#67 的反向）的仲裁。
 * 兩個視窗是兩個 renderer：來源的 dragend 與目標的 drop 到主行程的先後不固定，所以一律由這裡決定「這次拖曳歸誰」：
 *   start(src, key, id, sid)  來源 dragstart（key＝接的是哪台工作台，同 termKey；id＝終端 id；sid＝對話 id，只給舊版頁面用，可為 null）
 *   end(src)                  來源 dragend；之後 grace 毫秒內目標的 drop 仍算數（drop 與 dragend 誰先到不一定）
 *   active(dst, key)          目標問：現在有沒有別的視窗、同一台工作台的分頁拖曳可以接
 *   take(dst, key)            目標放開：接下來（回 { src, id, sid }），同一次拖曳只能被接一次；已拖出成新視窗的不能再接
 *   out(src, ref)             來源的拖出（ref＝終端 id；舊版頁面送的是對話 id）（cc:tab-out）：已經被別的視窗接走 → false（不再開新視窗）；否則記下「已拖出」、回 true
 *   gone(wc)                  某一頁關掉：它是來源就整筆作廢
 * 只認 src／dst 的身分（主行程的 webContents），不看頁面送來的網址。
 */
export function createTabMerge({ now = Date.now, grace = 3000 } = {}) {
  let d = null;
  const live = () => !!d && (!d.ended || now() - d.ended < grace);
  return {
    start(src, key, id, sid = null) { d = { src, key, id, sid: sid || null, ended: 0, taken: false, out: false }; },
    end(src) { if (d && d.src === src && !d.ended) d.ended = now(); },
    active(dst, key) { return live() && !d.taken && !d.out && d.src !== dst && d.key === key; },
    take(dst, key) {
      if (!this.active(dst, key)) return null;
      d.taken = true;
      return { src: d.src, id: d.id, sid: d.sid };
    },
    out(src, ref) {
      if (d && d.src === src && (d.id === ref || (!!d.sid && d.sid === ref)) && live()) {
        if (d.taken) return false;
        d.out = true;
      }
      return true;
    },
    gone(wc) { if (d && d.src === wc) d = null; },
    get current() { return d; },
  };
}
