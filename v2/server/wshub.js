// WebSocket 協定（T-036 S3，從 index.js 原樣搬出）：clients 連線表的 send／broadcast／toAttached、共用終端（shares：attach／detach／takeOver）、
// replayTo、wss（noServer）與 wsAuthorized／acceptWs、connection 與訊息分派、resolveStart／prepared／withAuth。
// clients 由 index.js 建立後注入（不在這裡 new）；token、isLocal、gate.check、revoked 的檢查順序留在 index.js 的兩個 upgrade 入口，
// 這裡只提供 acceptWs／wsAuthorized。terms、revoked 用 getter 注入：index.js 建立它們的時間比這個中樞晚，只在連線進來之後才讀。
import os from 'node:os';
import { WebSocketServer } from 'ws';
import { registry } from '../core/plugins.js';
import { termInfo } from '../core/pty.js';
import { createShare, join, leave, settle, claim, mayResize, viewFor, isUserInput } from '../core/termshare.js';
import { storeOf } from '../core/conversations.js';
import { settings, state } from '../core/settings.js';
import { pickAgent, resumeAgent, launchable } from '../core/agents/launchable.js';
import { authEnv, planEmpty } from '../core/agents/auth.js';
import * as agents from '../core/agents/index.js';
import { ensureShellPath } from '../core/shellpath.js';
import { askFile } from '../core/grill.js';
import { parse as devmark } from '../core/spec/devmark.js';

// 同一份 spec 的開發分頁（T-010 R5）：cwd 照 routes/spec.js 的 projKey 正規化（斜線方向、大小寫、結尾斜線不影響），編號不分大小寫；
// cwd 沒給＝家目錄（TermManager 的預設）
const dirKey = (p) => String(p || os.homedir()).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const sameSpec = (term, cwd, id) => dirKey(term.cwd) === dirKey(cwd) && String(term.specDev).slice(String(term.specDev).indexOf(':') + 1).toLowerCase() === String(id).toLowerCase();

/**
 * deps：clients（Set，index.js 建立）、terms（TermManager，getter）、index（ConversationIndex）、token、isLocal、testHooks、
 * ownerGrace、ptyInfo、findConv、liveTrack(t)、freshLive(id)（relay 寫入前重讀即時狀態）、remoteChanged()、revoked（Set，getter）。
 * 回傳 { wss, send, broadcast, toAttached, acceptWs, wsAuthorized, dropShare }（dropShare 給 terms.onKill 清共用終端的記帳）
 */
export function createWsHub(deps) {
  const { clients, token, testHooks, ownerGrace, ptyInfo, findConv } = deps;
  const starting = new Map(); // sessionId → 還在開的 WS start（等 PATH／resolveStart）；同一筆的第二個 start 等它開好再接上
  let clientSeq = 0;
  const send = (ws, msg) => { try { ws.send(JSON.stringify(msg)); } catch { /* */ } };
  const broadcast = (msg) => { for (const c of clients) send(c.ws, msg); };
  const toAttached = (id, msg) => { for (const c of clients) if (c.attached.has(id)) send(c.ws, msg); };

  // 多個前端共用一個終端（#49）：PTY 只有一個尺寸，以最近操作的前端（owner）為準。判定在 core/termshare.js，這裡只負責記帳與通知。
  // 每個接著的前端各收到一份 { cols, rows, owner, shared }：started／replay 的 size 欄位，之後有變化時推 tsize。
  const shares = new Map(); // 終端 id → { ...share 狀態, timer }
  const shareOf = (id) => { let s = shares.get(id); if (!s) { s = createShare(); shares.set(id, s); } return s; };
  const sizeFor = (t, c) => ({ cols: t.cols, rows: t.rows, ...viewFor(shareOf(t.id), c.id) });
  const pushSize = (t, except = null) => { for (const c of clients) if (c !== except && c.attached.has(t.id)) send(c.ws, { t: 'tsize', id: t.id, ...sizeFor(t, c) }); };
  const attachTerm = (c, t) => { // 接上後呼叫端自己把 size 帶在 started／replay 給 c，其他前端在這裡通知
    c.attached.add(t.id);
    if (join(shareOf(t.id), c.id, c.view) || shareOf(t.id).members.length <= 2) pushSize(t, c); // owner 換了，或「有沒有別的前端」變了
  };
  const detachTerm = (c, id) => {
    const terms = deps.terms;
    if (!c.attached.delete(id)) return;
    const s = shares.get(id); if (!s) return; // 終端已經關掉
    const r = leave(s, c.id);
    if (r.grace) { // owner 走了：寬限期內同一頁接回來就還給它，過了才讓剩下唯一的前端接手
      clearTimeout(s.timer);
      s.timer = setTimeout(() => { const t = terms.get(id); if (settle(s) && t) pushSize(t); }, ownerGrace);
      s.timer.unref?.();
    }
    const t = terms.get(id);
    if (!t) return;
    if (r.changed) pushSize(t);
  };
  const dropShare = (id) => { const s = shares.get(id); if (s) { clearTimeout(s.timer); shares.delete(id); } };
  // 使用者在這個前端操作（輸入、點終端、按「改用這個裝置的寬度」）：接手；新的 owner 收到通知後會照自己的版面送 size
  const takeOver = (c, id) => { const t = deps.terms.get(id); if (t && c.attached.has(id) && claim(shareOf(id), c.id)) pushSize(t); };

  // 把終端目前的畫面重播給 c（四處 replay 共用）。t.screen 沒有 snapshotSeq（本地鏡像）：同步送，跟以前一樣。
  // 有（主機代理）：先暫存這條連線在等待期間收到的 out（連同 seq），快照回來後送 replay，再只補 seq 大於快照 seq 的，之後恢復即時轉送。
  // opt.term：帶 termInfo；opt.skipEmpty：快照是空的就不送
  const replayTo = (c, t, { term = false, skipEmpty = false } = {}) => {
    const emit = (d) => { if (skipEmpty && !d) return; send(c.ws, { t: 'replay', id: t.id, d, ...(term ? { term: termInfo(t) } : {}), size: sizeFor(t, c) }); };
    if (typeof t.screen.snapshotSeq !== 'function') return emit(t.screen.snapshot());
    const h = { buf: [] };
    if (!c.holds) c.holds = new Map();
    if (!c.holds.has(t.id)) c.holds.set(t.id, new Set());
    c.holds.get(t.id).add(h);
    const done = () => { const s = c.holds.get(t.id); s.delete(h); if (!s.size) c.holds.delete(t.id); };
    return t.screen.snapshotSeq().then((snap) => {
      done();
      if (!clients.has(c) || !c.attached.has(t.id)) return; // 等的期間斷線或已 detach：不送
      if (deps.terms.get(t.id) !== t) { c.attached.delete(t.id); return send(c.ws, { t: 'gone', id: t.id }); } // 等的期間終端被收掉或換掉：快照已過期
      emit(snap.text);
      for (const o of h.buf) if (o.seq > snap.seq) send(c.ws, o.msg);
    }, () => { done(); });
  };

  const wss = new WebSocketServer({ noServer: true });
  const wsAuthorized = (req) => { try { const u = new URL(req.url, 'http://x'); return u.pathname === '/ws' && u.searchParams.get('token') === token; } catch { return false; } };
  const acceptWs = (req, socket, head, device) => wss.handleUpgrade(req, socket, head, (ws) => {
    const gate = testHooks?.beforeWsRegister?.(ws, req); // 測試專用：放行後、登記進 clients 之前（Promise 會被 await）；不傳時同步照舊
    if (!gate || typeof gate.then !== 'function') return wss.emit('connection', ws, device);
    ws.on('error', () => {}); // 等的期間還沒有 handler：斷線的 error 不能變成未捕捉
    gate.then(() => {}, () => {}).then(() => { if (ws.readyState === ws.OPEN) wss.emit('connection', ws, device); });
  });

  wss.on('connection', (ws, device = null) => {
    const terms = deps.terms;
    // remote／device：從遠端入口連進來的裝置（關閉遠端、撤銷裝置時要能中斷）；id／view：共用終端時認連線與「同一頁」（#49）
    const c = { ws, attached: new Set(), remote: !!device, device, id: ++clientSeq, view: '' };
    if (device && deps.revoked.has(device.id)) return ws.terminate(); // 連線途中被撤銷
    clients.add(c);
    send(ws, { t: 'hello', pty: terms.available, ptyMode: ptyInfo.mode, ptyReason: ptyInfo.reason, terms: terms.list() });
    if (device) deps.remoteChanged(); // 清單上的「連線中」
    ws.on('message', async (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      try {
        if (m.t === 'hi') c.view = typeof m.view === 'string' ? m.view.slice(0, 64) : ''; // 連上後的第一則：這一頁的識別
        else if (m.t === 'start' && m.kind === 'shell') {
          // 乾淨的 Terminal（docs/AI/terminal.md）：不經 resolveStart（不挑 agent、不讀登入方式），每次都開新的；cwd 'last'＝上次開新對話的目錄
          await ensureShellPath();
          { const h = testHooks?.beforeStartSpawn?.({ sessionId: null, shell: true }); if (h) await h; } // 測試專用（見 index.js start() 選項註解）；沒傳時不多一個 await
          if (!clients.has(c)) return;
          let cwd = typeof m.cwd === 'string' && m.cwd ? m.cwd : null;
          if (cwd === 'last') cwd = (await state.get()).lastCwd || null;
          if (cwd === 'home') cwd = null; // TermManager 用家目錄
          const t = terms.startShell({ cwd, cols: m.cols, rows: m.rows });
          attachTerm(c, t);
          send(ws, { t: 'started', ref: m.ref, term: termInfo(t), size: sizeFor(t, c) });
          broadcast({ t: 'term', term: termInfo(t) });
          replayTo(c, t, { skipEmpty: true });
        } else if (m.t === 'start') {
          // 同一筆對話正在開（第一次開分頁要等 PATH 補好，可能 1～5 秒）：等它開好再接上同一個，不起第二個 claude（#97）
          while (m.sessionId && starting.has(m.sessionId)) await starting.get(m.sessionId);
          const ex = m.sessionId && terms.bySession(m.sessionId);
          if (ex) { // 已在別處開著：接上同一個終端，不起第二個 claude；也不改 PTY 尺寸（照現有尺寸顯示，見 #49）
            attachTerm(c, ex);
            send(ws, { t: 'started', ref: m.ref, term: termInfo(ex), size: sizeFor(ex, c) });
            replayTo(c, ex, { term: true });
            return;
          }
          let opened = () => {};
          if (m.sessionId) starting.set(m.sessionId, new Promise((r) => { opened = r; }));
          try {
            await ensureShellPath(); // 第一次開分頁時 PATH 可能還在補（#97）
            const cfg = await resolveStart(m, findConv);
            // 一次問完插件開著才告訴 claude 題目檔位置；沒有這個變數時 skill 退回 AskUserQuestion
            const grillOn = registry.switch(await settings.get(), 'grill'); // 只看開關（不看 declOn，B9）：與舊的 isOn 相同
            { const h = testHooks?.beforeStartSpawn?.({ sessionId: m.sessionId || null, shell: false }); if (h) await h; } // 測試專用（見 index.js start() 選項註解）；沒傳時不多一個 await
            if (!clients.has(c)) return; // 等的期間這個前端斷線了：不開（接上一個永遠不會離開的前端會卡住 owner，見 #49）；重連後會重送 start
            // spec 開發指示開的分頁（T-009）：帶模式與編號給 Claude 端的報告守門 hook，不看插件開關（D9）；兩者都沒有時照舊傳 null
            const dev = devmark(m.prefill);
            const env = grillOn || dev ? (id) => ({ ...(grillOn ? { CC_WB_ASK: askFile(id) } : {}), ...(dev ? { CC_WB_SPEC_DEV: `${dev.mode}:${dev.id}` } : {}) }) : null;
            // 同一份 spec 已在實做（T-010 R5、D15、D16）：同專案、同編號、還活著的開發分頁（auto／dev 都算）。
            // 這裡到 terms.start 之間沒有 await，兩個前端同時送出不會都通過
            const other = dev && terms.list().find((x) => x.alive && x.specDev && sameSpec(x, cfg.cwd, dev.id));
            if (other && !m.takeover) return send(ws, { t: 'spec-dev-busy', ref: m.ref, other });
            if (other) { terms.kill(other.id); broadcast({ t: 'term-closed', id: other.id }); } // 轉移：結束舊分頁，新對話靠 spec、Trace、回顧、報告與 git log 接續
            const t = terms.start({ ...cfg, cols: m.cols, rows: m.rows, prefill: m.prefill, env, ...(dev ? { specDev: `${dev.mode}:${dev.id}` } : {}) });
            deps.liveTrack(t);
            attachTerm(c, t);
            if (!m.sessionId) state.update((s) => { s.lastCwd = t.cwd; }).catch(() => {});
            send(ws, { t: 'started', ref: m.ref, term: termInfo(t), size: sizeFor(t, c) });
            broadcast({ t: 'term', term: termInfo(t) });
            replayTo(c, t, { skipEmpty: true });
          } finally { if (m.sessionId) { starting.delete(m.sessionId); opened(); } }
        } else if (m.t === 'attach') {
          const t = terms.get(m.id); if (!t) return send(ws, { t: 'gone', id: m.id });
          attachTerm(c, t);
          replayTo(c, t, { term: true });
        } else if (m.t === 'detach') detachTerm(c, m.id);
        else if (m.t === 'in') {
          const d = String(m.d || '');
          if (isUserInput(d)) takeOver(c, m.id); // xterm 的自動回覆（焦點、游標位置…）不算操作
          terms.write(m.id, d);
        } else if (m.t === 'relay') { await deps.freshLive(m.id); send(ws, { t: 'relayed', ref: m.ref, id: m.id, refused: terms.relay(m.id, String(m.d || '')) }); }
        else if (m.t === 'claim') takeOver(c, m.id);
        else if (m.t === 'size') {
          // 只有 owner 的版面決定 PTY 尺寸；其他前端送來的丟掉（它們的版面變化不可以動到 PTY）
          const t = terms.get(m.id);
          if (t && mayResize(shareOf(t.id), c.id) && terms.resize(m.id, m.cols | 0, m.rows | 0)) pushSize(t);
        } else if (m.t === 'kill') { terms.kill(m.id); broadcast({ t: 'term-closed', id: m.id }); }
      } catch (e) { send(ws, { t: 'error', ref: m.ref, id: m.id, m: String(e?.message || e) }); }
    });
    const bye = () => {
      if (!clients.delete(c)) return;
      for (const id of [...c.attached]) detachTerm(c, id);
      if (device) deps.remoteChanged();
    };
    ws.on('close', bye); ws.on('error', bye);
  });

  return { wss, send, broadcast, toAttached, acceptWs, wsAuthorized, dropShare };
}

export const RESUME_EMPTY = '這筆對話還沒有可接續的內容（agent 只接續有對話內容的 session），無法開啟；沒有內容的 session 結束後會被 agent 自己刪掉';
export async function resolveStart(m, findConv) {
  const se = await settings.get(); const st = await state.get();
  if (m.sessionId) {
    let c = await findConv(m.sessionId);
    if (!c) throw new Error('找不到該對話');
    // 已被 agent 接續到新 session（claude 的 continued-in，store.follow）：開最新那筆，否則會從舊分叉點再長出另一條
    for (let i = 0; i < 5 && c.state === 'recent'; i++) {
      const next = await storeOf(c).follow(c.file); const n = next && next.sessionId !== c.id && (await findConv(next.sessionId));
      if (!n) break; c = n;
    }
    if (c.state !== 'recent') throw new Error('對話已歸檔，請先還原');
    // store 標了 resumable:false（gemini：沒有可接續的內容，--resume 不認它，Q10）：不 spawn、給可讀的原因（#87）
    if (c.resumable === false) throw new Error(RESUME_EMPTY);
    // resume 一律開這筆對話自己的 agent（清單記錄的 agent，#78；缺欄位＝LEGACY_AGENT），不看新對話的預設；那個 agent 沒啟用就拋錯、不 spawn（R13）
    return { ...(await prepared(resumeAgent(c, se), se)), sessionId: c.id, cwd: c.projectCwd || c.cwd, title: c.title };
  }
  let cwd = m.cwd || se.defaultCwd;
  if (cwd === 'last') cwd = st.lastCwd || 'home';
  if (cwd === 'home') cwd = null; // TermManager 會用家目錄
  const pick = (v) => (v && v !== 'default' ? v : null);
  // 新對話框選的 agent（m.agent，沒啟用就拋錯）或預設 agent（defaultAgentOf；一個都沒啟用就拋錯，R13）；model／effort 的預設取該 agent 的 settings.agents[id]
  const id = pickAgent(m.agent, se);
  const pref = se.agents[id] || {};
  return { ...(await prepared(id, se)), cwd, model: pick(m.model || pref.model), effort: pick(m.effort || pref.effort) };
}
// 新對話與 resume 共用：能不能開＋登入方式＋自動壓縮觸發點（CC-74；只有 claude 的設定有這欄，其他 agent 的 launch 不看）
async function prepared(id, se) {
  const L = await withAuth(await launchable(id, se), se);
  const at = se.agents[L.agent]?.autoCompactAt, noRelay = se.agents[L.agent]?.ctxRelay === false;
  return at || noRelay ? { ...L, ...(at ? { autoCompactAt: at } : {}), ...(noRelay ? { ctxRelay: false } : {}) } : L;
}
// 登入方式（T-002 R17）：可以 spawn 時才組環境計畫。未指定＝空計畫、不加任何鍵（cfg 與改動前相同）；
// 選定的 token／key 未就緒＝不 spawn，開一個顯示原因的分頁（authBlocked：前端給「到設定 → Agent」的按鈕），不退回別的方式（D32）
async function withAuth(L, se) {
  if (L.unavailable) return L;
  const plan = await authEnv(L.agent, se, { store: settings });
  if (plan.error) return { ...L, unavailable: plan.error, authBlocked: true };
  if (planEmpty(plan)) return L;
  // 對話裡再跑 claude 時補同一種登入方式（CC-126）；選 account＝空順序，照樣經 childAuth.env 拿掉繼承來的提示（CC-128）
  const ca = agents.get(L.agent)?.childAuth;
  return { ...L, auth: plan, ...(ca ? { childAuth: ca.order(se) } : {}) };
}
