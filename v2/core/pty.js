// 終端託管：
// - PTY 生命週期與 WebSocket 脫鉤：前端重載只會重新 attach，claude 不會被殺；輸出進 headless 鏡像（t.screen，core/termmirror.js），重播送它的序列化狀態。
// - 新對話用 `claude --session-id <uuid>` 預先指定 id，分頁一開就知道自己是哪筆對話。
// - /clear 會讓 claude 開新 session（新 jsonl）：追蹤輸入行，偵測到 /clear 後問 agent 的 SessionStore 有沒有新冒出的 session 並重綁。
// - claude 自己把對話接續到新 session（舊檔尾 continued-in）時也重綁（followContinued，store.follow）。
// - 不能預先指定 id 的 agent（codex，caps.preassignSessionId=false）：新對話先以 sessionId:null 開，spawn 前快照、
//   使用者送出第一句起找新冒出的存檔來綁定（_watchNewSession，R9／#83）。
// 存檔在哪、長什麼樣只有 store 知道（core/agents/<id>/store.js，docs/AI/agents-session.md）。
import fs from 'node:fs';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { folderOf } from './paths.js';
import * as agents from './agents/index.js';
import { applyAuthEnv } from './agents/auth.js';
import { bgSessions } from './bgsessions.js';
import { keyOf } from './convmeta.js';
import { shellLaunch } from './shell.js';
import { createMirror } from './termmirror.js';

export const BUSY_WITHIN_MS = 3000; // 最近幾毫秒內 PTY 有輸出＝進行中（#68；前端 markActivity 是 900ms，這裡放寬，寧可多問）
const PASTE_KEEP = 4096;             // 追行時一段貼上最多記多少字（_unwrapPaste）
export const CLEAR_REBIND_MS = 90000; // /clear 後等新 session 的上限；逾時代表該版 /clear 是同 session 清空

export async function loadPtySpawn() {
  try { const m = await import('@lydell/node-pty'); return m.spawn || (m.default && m.default.spawn) || null; }
  catch { return null; }
}

export class TermManager {
  // spawnFn 測試可注入假的；要 spawn 什麼（bin／args／env）一律問 agent adapter 的 launch()（core/agents，docs/AI/agents.md）
  // onKill(id)：終端被關掉（不論從哪條路）時通知，server 用來清掉跟著終端 id 記的狀態
  // rebindMs：新對話綁定存檔的逾時（從使用者送出算起；測試可縮短）。/clear 重綁照舊用 CLEAR_REBIND_MS
  constructor({ spawnFn, onEvent = () => {}, onKill = () => {}, rebindMs = CLEAR_REBIND_MS, hostOps = null } = {}) {
    this.hostOps = hostOps; // PTY 主機客戶端（killAllAndExit／killAllAndWait）；null＝行程內 PTY
    // pid 晚到、rebind 換了 sessionId 時，把新的值推給主機保存的 meta（GAP-1）；行程內 PTY 沒有 meta()，什麼都不做
    this.onEvent = (t, ev) => { if (ev && (ev.t === 'pid' || ev.t === 'rebind')) this._pushMeta(t); onEvent(t, ev); };
    this.spawnFn = spawnFn; this.onKill = onKill; this.terms = new Map(); this.rebindMs = rebindMs;
    this.clearSeen = new Set(); this.clearChecks = new Map(); // /clear 新檔：已判定過的 session id／排定要檢查的（_checkClearChild）
  }
  get available() { return !!this.spawnFn; }
  list() { return [...this.terms.values()].map(pub); }
  get(id) { return this.terms.get(id) || null; }
  // 進行中的終端（#68 關閉 App 前確認）：還活著、最近 within 毫秒內 PTY 有輸出（思考動畫、工具輸出都會一直吐字）
  busy({ within = BUSY_WITHIN_MS, now = Date.now() } = {}) {
    return [...this.terms.values()].filter((t) => t.alive && t.lastOutAt && now - t.lastOutAt <= within)
      .map((t) => ({ ...pub(t), lastOutAt: t.lastOutAt }));
  }
  // sessionId 可以是 null（還沒綁定的 codex 新對話，#81）：null 不是 key，一律不配對
  bySession(sessionId) { if (!sessionId) return null; return [...this.terms.values()].find((t) => t.sessionId === sessionId && t.alive) || null; }

  // opts: { agent（省略＝LEGACY_AGENT：呼叫端一律帶 resolveStart 算好的 agent，省略只剩測試與舊呼叫）, sessionId（resume）| cwd（新對話）, prefill, model, effort, autoCompactAt（claude 自動壓縮觸發點，CC-74）, cols, rows, title, env(termId)→額外環境變數,
  //         bin（有 requires 的 adapter：偵測到的指令路徑）, unavailable（偵測不過時給人看的訊息：開一個不 spawn 的分頁顯示它，#81）,
  //         auth（登入方式的環境計畫：呼叫端先 await agents/auth.js 的 authEnv；沒給或空的＝env 原樣，T-002 R17）,
  //         authBlocked（unavailable 是因為選定的登入方式未就緒：termInfo 多帶 authBlocked，前端給「到設定 → Agent」的按鈕）,
  //         childAuth（adapter childAuth.order 算的嘗試順序：PTY 環境再經 adapter 的 childAuth.env 裝轉接，CC-126） }
  start(opts = {}) {
    if (!this.spawnFn) throw new Error('PTY 不可用');
    const agent = agents.get(opts.agent || agents.LEGACY_AGENT);
    if (!agent) throw new Error(`未知的 agent：${opts.agent}`);
    const resume = !!opts.sessionId;
    // caps.preassignSessionId=false（codex）：新對話先以 sessionId:null 開，綁到存檔是 store 的事（R9）；claude 照舊先給 UUID
    const sessionId = resume ? opts.sessionId : agent.caps.preassignSessionId ? randomUUID() : null;
    // cwd 不存在時 node-pty 會在 worker 非同步拋 error 267（接不到、整個 app 崩），必須事前檢查；launch 拿到的是退回後的 cwd
    let cwd = opts.cwd || os.homedir(); let note = '';
    if (!fs.existsSync(cwd)) { note = `原工作目錄不存在：${cwd}，已改用家目錄（專案資料夾可能已改名或刪除）`; cwd = os.homedir(); }
    const cols = opts.cols || 100, rows = opts.rows || 30;
    if (opts.unavailable) return this._unavailable(agent, { sessionId, cwd, cols, rows, note, message: opts.unavailable, authBlocked: !!opts.authBlocked });
    const { bin, args, env } = agent.launch({ mode: resume ? 'resume' : 'new', sessionId, cwd, model: opts.model, effort: opts.effort, prefill: opts.prefill, autoCompactAt: opts.autoCompactAt, ...(opts.ctxRelay === false ? { ctxRelay: false } : {}), ...(opts.bin ? { bin: opts.bin } : {}) });
    const id = randomUUID();
    let extra = {}; try { extra = (opts.env && opts.env(id)) || {}; } catch { /* */ }
    // 不預先指定 id 的新對話（R9）：spawn 之前拍快照——之後才出現、cwd 相符、沒被其他終端佔用的最早一檔就是這個分頁的
    const bind = sessionId ? null : this._snapshot(agent.store, cwd);
    let spawnEnv = applyAuthEnv({ ...env, ...extra }, opts.auth); // 計畫是空的＝原樣（同一個物件）
    if (opts.childAuth && agent.childAuth) spawnEnv = agent.childAuth.env(spawnEnv, opts.childAuth); // 對話裡再跑 claude 的轉接（CC-126）
    const startedAt = Date.now();
    const meta = { id, agent: agent.id, sessionId, cwd, cols, rows, title: opts.title || (resume ? '' : '新對話'), model: resume ? null : (opts.model || null), startedAt, ...(opts.specDev ? { specDev: opts.specDev } : {}) };
    const p = this.spawnFn(bin, args, { name: 'xterm-256color', cols, rows, cwd, env: spawnEnv, id, meta }); // id／meta：主機模式用（領養還原 termInfo，GAP-1）；行程內 node-pty 忽略
    const t = {
      cols, rows, // PTY 目前的尺寸：多個前端共用時由 server 告訴每個前端（#49）
      id, sessionId, cwd, folder: folderOf(cwd), title: opts.title || (resume ? '' : '新對話'),
      model: resume ? null : (opts.model || null), startedAt, lastOutAt: 0, alive: true, exitCode: null,
      pty: p, screen: createMirror({ cols, rows }), lineBuf: '', clearedFrom: null, clearAt: 0, clearTimer: null,
      exited: null, resolveExited: null, // PTY 的 onExit 進來時 resolve（killAllAndWait 用，#69）
    };
    t.exited = new Promise((r) => { t.resolveExited = r; });
    t.agent = agent.id; t.tui = agent.tui; // TuiProfile：追行比對 newSessionCommands、隨 termInfo 下發（#77）
    if (this._takePid(t)) this._pushMeta(t); // 即時狀態用 PTY pid 對應 sessions/<pid>.json（#145）；agent 終端的 pid 不進 termInfo
    if (opts.specDev) t.specDev = opts.specDev; // spec 開發分頁（T-010 R5）：'<mode>:<id>'，server 用來擋同一份 spec 開第二個實做分頁
    this.terms.set(t.id, t);
    if (note) this._out(t,`\x1b[33m[cc] ${note}\x1b[0m\r\n`);
    // lastOutAt：claude 最後一次真的吐輸出的時間（busy() 用；[cc] 提示經 _out 但不算）
    p.onData((d) => { t.lastOutAt = Date.now(); if (!t.pid && this._takePid(t)) this.onEvent(t, { t: 'pid' }); this._out(t, d); });
    p.onExit(({ exitCode }) => { t.alive = false; t.exitCode = exitCode; t.resolveExited(); this._stopClearWatch(t); this._stopWatchNew(t); this.onEvent(t, { t: 'exit', code: exitCode }); });
    // 計時何時起算（caps.sessionFileOn）：'firstMessage'（codex：rollout 要到第一句才建立）等使用者第一次送出；
    // 帶 prefill 時 agent 啟動就自己送出第一句，等同已送出
    if (bind) this._watchNewSession(t, { snap: bind, armed: agent.caps.sessionFileOn !== 'firstMessage' || !!String(opts.prefill || '').trim() });
    return t;
  }
  // 乾淨的 Terminal（docs/AI/terminal.md）：使用者的 shell，不屬於任何 agent、不綁存檔（sessionId 永遠 null）、不追行（不會觸發 /clear 重綁）。
  // termInfo 多帶 kind:'shell'、agent／tui 為 null（前端據此不給 agent 的動作、模型、用量）。launch 可注入（測試用）
  startShell(opts = {}, launch = shellLaunch) {
    if (!this.spawnFn) throw new Error('PTY 不可用');
    let cwd = opts.cwd || os.homedir(); let note = '';
    if (!fs.existsSync(cwd)) { note = `工作目錄不存在：${cwd}，已改用家目錄`; cwd = os.homedir(); }
    const cols = opts.cols || 100, rows = opts.rows || 30;
    const { bin, args, env } = launch();
    const id = randomUUID(), startedAt = Date.now();
    const meta = { id, kind: 'shell', agent: null, sessionId: null, cwd, cols, rows, title: 'Terminal', model: null, startedAt };
    const p = this.spawnFn(bin, args, { name: 'xterm-256color', cols, rows, cwd, env, id, meta }); // id／meta：主機模式用（GAP-1）
    const t = {
      cols, rows, id, sessionId: null, cwd, folder: folderOf(cwd), title: 'Terminal', kind: 'shell', agent: null, tui: null,
      model: null, startedAt, lastOutAt: 0, alive: true, exitCode: null,
      pty: p, screen: createMirror({ cols, rows }), lineBuf: '', clearedFrom: null, clearAt: 0, clearTimer: null, exited: null, resolveExited: null,
    };
    t.exited = new Promise((r) => { t.resolveExited = r; });
    if (this._takePid(t)) this._pushMeta(t); // 資訊欄的 PID 分類（termInfo 只有 shell 帶 pid）
    this.terms.set(t.id, t);
    if (note) this._out(t, `\x1b[33m[cc] ${note}\x1b[0m\r\n`);
    p.onData((d) => { t.lastOutAt = Date.now(); if (!t.pid && this._takePid(t)) this.onEvent(t, { t: 'pid' }); this._out(t, d); });
    p.onExit(({ exitCode }) => { t.alive = false; t.exitCode = exitCode; t.resolveExited(); this.onEvent(t, { t: 'exit', code: exitCode }); });
    return t;
  }
  // 領養主機上既有的終端（T-035 R6／R7）：list 的每一筆是 { id, meta, alive, lastOutAt, proxy }（proxy 是主機客戶端建好的 PTY 代理）。
  // id 沿用主機上的原 UUID，termInfo 由 meta 還原；不經 onEvent（不廣播 start），回傳新放進來的 t，呼叫端補掛 liveTrack。
  // t.screen 是代理：snapshot() 回 Promise<string>、snapshotSeq() 回 Promise<{text,seq}>，write 不做事（鏡像在主機，離線期間的輸出也在裡面）。
  adopt(list) {
    const out = [];
    for (const e of Array.isArray(list) ? list : []) {
      const p = e && e.proxy, m = (e && e.meta) || {};
      const id = String((e && e.id) || '');
      if (!p || !id || this.terms.has(id)) continue;
      const cwd = typeof m.cwd === 'string' && m.cwd ? m.cwd : os.homedir();
      const cols = m.cols > 0 ? m.cols | 0 : 100, rows = m.rows > 0 ? m.rows | 0 : 30;
      const ag = m.agent ? agents.get(m.agent) : null;
      const t = {
        cols, rows, id, sessionId: m.sessionId || null, cwd, folder: folderOf(cwd), title: m.title || '',
        model: m.model || null, startedAt: Number(m.startedAt) || Date.now(), lastOutAt: Number(e.lastOutAt) || 0, alive: e.alive !== false, exitCode: e.alive === false && Number.isInteger(e.exitCode) ? e.exitCode : null,
        pty: p, lineBuf: '', clearedFrom: null, clearAt: 0, clearTimer: null, exited: null, resolveExited: null, adopted: true,
        screen: { write() {}, resize() {}, dispose() {}, snapshot: async () => (await p.snapshotSeq()).text, snapshotSeq: () => p.snapshotSeq() },
      };
      if (m.kind) t.kind = m.kind;
      t.agent = m.agent || null; t.tui = ag ? ag.tui : null;
      if (m.specDev) t.specDev = m.specDev;
      if (Number.isSafeInteger(m.pid) && m.pid > 0) t.pid = m.pid; else this._takePid(t);
      t.exited = t.alive ? new Promise((r) => { t.resolveExited = r; }) : Promise.resolve();
      this.terms.set(id, t);
      if (t.alive) {
        p.onData((d) => { t.lastOutAt = Date.now(); if (!t.pid && this._takePid(t)) this.onEvent(t, { t: 'pid' }); this._out(t, d); });
        p.onExit(({ exitCode }) => { t.alive = false; t.exitCode = exitCode; t.resolveExited(); this._stopClearWatch(t); this._stopWatchNew(t); this.onEvent(t, { t: 'exit', code: exitCode }); });
        // 還沒綁到存檔的新對話（伺服器重啟前的監看隨舊伺服器沒了）：以現在的快照重新監看，armed 規則同 start（不知道有沒有送過第一句，照沒送過算）
        if (ag && !t.sessionId && t.kind !== 'shell') this._watchNewSession(t, { snap: this._snapshot(ag.store, cwd), armed: ag.caps?.sessionFileOn !== 'firstMessage' });
      }
      out.push(t);
    }
    return out;
  }
  // 指令找不到／版本太舊（AC1.3、AC1.4）：不 spawn，開一個已結束的分頁把原因寫在終端裡（走既有的 started＋replay，前端不必另做畫面）
  _unavailable(agent, { sessionId, cwd, cols, rows, note, message, authBlocked = false }) {
    const red = (s) => s.split('\n').map((l) => `\x1b[31m${l}\x1b[0m`).join('\r\n');
    const t = {
      cols, rows, id: randomUUID(), sessionId, cwd, folder: folderOf(cwd), title: `${agent.label || agent.id} 無法啟動`,
      model: null, startedAt: Date.now(), lastOutAt: 0, alive: false, exitCode: null, unavailable: true,
      pty: null, screen: createMirror({ cols, rows }), lineBuf: '', clearedFrom: null, clearAt: 0, clearTimer: null, exited: Promise.resolve(), resolveExited: () => {},
    };
    t.agent = agent.id; t.tui = agent.tui;
    if (authBlocked) t.authBlocked = true; // 只有這種分頁才有這個鍵（其他終端的 termInfo 逐字不變）
    this.terms.set(t.id, t);
    if (note) t.screen.write(`\x1b[33m[cc] ${note}\x1b[0m\r\n`);
    t.screen.write(`${red('[cc] ' + message)}\r\n\x1b[90m（沒有啟動任何程式。修正後關掉這個分頁再開一次新對話）\x1b[0m\r\n`);
    return t;
  }
  // Windows 的 node-pty 在 spawn() 剛回傳時 pid 是 0，第一次輸出前才有值
  _takePid(t) {
    const { pid } = t.pty;
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    t.pid = pid; return true;
  }
  // 主機模式：把會變的欄位（pid、sessionId、標題、模型）推給主機的 meta（meta-update），領養後 termInfo 才還原得對
  _pushMeta(t) {
    if (!t || !t.pty || typeof t.pty.meta !== 'function') return;
    const patch = { sessionId: t.sessionId || null, title: t.title || '', model: t.model || null };
    if (t.pid) patch.pid = t.pid;
    try { t.pty.meta(patch); } catch { /* 通道斷了 */ }
  }
  _out(t, d) {
    t.screen.write(d);
    // 主機模式（t.screen 有 snapshotSeq）：附上主機給這段輸出的 seq，server 的 replayTo 用它去重；送前端前會拿掉
    this.onEvent(t, t.screen.snapshotSeq && Number.isSafeInteger(t.pty?.seq) ? { t: 'out', d, seq: t.pty.seq } : { t: 'out', d });
  }
  write(id, d) {
    const t = this.terms.get(id); if (!t || !t.alive) return false;
    if (t.newWatch) this._watchInput(t, d); // 綁定的快照要在 PTY 收到這次 Enter 之前拍（#83）
    t.pty.write(d); if (t.kind !== 'shell') this._trackLine(t, d); return true; // Terminal 沒有 agent 指令可追
  }
  relay(id, d) {
    const t = this.terms.get(id);
    if (!t || !t.alive || t.kind === 'shell') return 'gone';
    if (t.live?.status === 'waiting') return 'waiting';
    this.write(id, d);
    return null;
  }
  // 回傳記錄的尺寸有沒有變（server 用來決定要不要通知接著這個終端的前端）
  resize(id, cols, rows) {
    const t = this.terms.get(id); if (!t || !t.alive) return false;
    try { t.pty.resize(cols, rows); } catch { return false; }
    if (!(cols > 0 && rows > 0) || (t.cols === cols && t.rows === rows)) return false;
    t.cols = cols; t.rows = rows; t.screen.resize(cols, rows); return true;
  }
  kill(id, { signal = true } = {}) {
    const t = this.terms.get(id); if (!t) return;
    this._stopClearWatch(t); this._stopWatchNew(t); clearTimeout(t.contTimer);
    // 主機模式的代理有 remove：主機收掉 PTY 並刪紀錄、釋放鏡像（PTY 已自行結束也要送，否則重啟後會被領養回來）
    if (signal && typeof t.pty?.remove === 'function') { try { t.pty.remove(); } catch { /* */ } }
    else if (signal && t.alive) { try { t.pty.kill(); } catch { /* */ } }
    this.terms.delete(id); t.screen.dispose();
    try { this.onKill(id); } catch { /* */ }
  }
  // 主機模式（hostOps＝PTY 主機客戶端，T-035 R9）：終端由主機一次收掉，這裡只把它們從清單移除、不逐一送 kill；行程內模式維持原本實作
  _forgetAll() {
    for (const id of [...this.terms.keys()]) this.kill(id, { signal: !this.hostOps });
    for (const tm of this.clearChecks.values()) clearTimeout(tm);
    this.clearChecks.clear();
  }
  // 主機模式回 Promise（送 kill-all-and-exit、等 ack 上限 1 秒、不等 PTY）；行程內模式回 undefined
  killAll() {
    this._forgetAll();
    if (this.hostOps) return this.hostOps.killAllAndExit();
  }
  // 即時狀態（#145，docs/AI/livestatus.md）：v＝live 模組的解析結果或 null。只留前端要的四欄（socket 路徑、cwd 不外流，遠端前端也收得到），
  // 回傳這四欄有沒有變（server 據此決定要不要推 live；sessionId 變了但四欄相同＝不推）
  setLive(id, v) {
    const t = this.terms.get(id); if (!t) return false;
    const live = v ? Object.freeze({ status: v.status ?? null, raw: v.raw ?? null, name: v.name ?? null, nameSource: v.nameSource ?? null }) : null;
    const old = t.live || null;
    if (old === live || (old && live && LIVE_KEYS.every((k) => old[k] === live[k]))) return false;
    if (live) t.live = live; else delete t.live;
    return true;
  }
  // 結束 App 用（#69）：kill 全部後等 PTY 真的結束（onExit）才 resolve。node-pty 的 native exit 回呼若在 Electron
  // 收掉 Node 環境之後才進來會丟 Napi::Error → SIGABRT。timeout 內沒結束的補 SIGKILL 再等 forceTimeout；
  // 一定會 resolve（不讓 App 卡住不結束），pending＝到最後仍沒結束的數量（>0 時結束仍可能 SIGABRT，是有上限的取捨）。
  // Windows 的 node-pty 不支援帶 signal 的 kill，跳過 SIGKILL 那段
  async killAllAndWait({ timeout = 2000, forceTimeout = 1000 } = {}) {
    const live = [...this.terms.values()].filter((t) => t.alive);
    if (this.hostOps) { // 主機模式：照 B3 的時序由主機等 onExit（2000／1000 ms），回 {pending}；終端先立即從清單移除
      this._forgetAll();
      return this.hostOps.killAllAndWait({ count: live.length });
    }
    this.killAll();
    const until = (ms, list) => new Promise((r) => {
      const timer = setTimeout(r, ms);
      Promise.all(list.map((t) => t.exited)).then(() => { clearTimeout(timer); r(); });
    });
    await until(timeout, live);
    const stuck = live.filter((t) => t.alive);
    if (!stuck.length || process.platform === 'win32') return { pending: stuck.length };
    for (const t of stuck) { try { t.pty.kill('SIGKILL'); } catch { /* Windows 不支援 signal */ } }
    await until(forceTimeout, stuck);
    return { pending: stuck.filter((t) => t.alive).length };
  }

  // 所有輸入都經 write()：逐字元追當前這一行，Enter 時整行是 tui.newSessionCommands 之一（claude：剛好是 /clear）才觸發。
  // 遇控制字元／ESC 序列（方向鍵、bracketed paste 標記）放棄本行，寧可漏判；誤判也安全（逾時即放棄）。
  // 焦點回報 ESC[I／ESC[O（claude 開了 ?1004h）要先濾掉：動作按鈕注入 /clear 後 focus() 回終端，
  // ESC[I 會夾在 /clear 與 Enter 之間，照一般 ESC 處理會清掉這行 → 漏判。
  // tui.paste.wrapInject（codex）：inject 的單行也包 bracketed paste，貼上標記同樣先剝掉（#84，AC3.4；_unwrapPaste）。
  // claude 不剝：貼上的 /clear 不從這裡觸發。claude 只要真的執行了 /clear（不論打法：補全選單、Tab、貼上），
  // 新檔檔頭的 derived-from 會由 _checkClearChild 重綁；這裡追按鍵只是備援。codex／gemini 的存檔沒有這種連結，只靠這裡。
  _trackLine(t, d) {
    d = d.replace(/\x1b\[[IO]/g, '');
    if (t.tui?.paste?.wrapInject) d = this._unwrapPaste(t, d);
    for (const ch of d) {
      const c = ch.charCodeAt(0);
      if (c === 13 || c === 10) { const line = t.lineBuf.trim(); t.lineBuf = ''; if (isNewSessionLine(line, t.tui)) this._newSessionLine(t); }
      else if (c === 127 || c === 8) t.lineBuf = t.lineBuf.slice(0, -1);
      else if (c < 32) { t.lineBuf = ''; if (c === 27) return; }
      else t.lineBuf += ch;
    }
  }
  // 貼上區塊換成裡面的文字；內含換行的整段換成一個控制字元（作廢這一行：多行內容最後一行剛好是 /clear 不算）。
  // 一段貼上可能拆成好幾次 write()：還沒看到 \x1b[201~ 的部分記在 t.paste（{ body, nl }，body 最多留 PASTE_KEEP 字——
  // 太長的不可能是指令，當作作廢），等結束標記再一起判斷
  _unwrapPaste(t, d) {
    let out = '';
    for (;;) {
      if (t.paste) {
        const e = d.indexOf('\x1b[201~'); const part = e < 0 ? d : d.slice(0, e);
        t.paste.nl ||= /[\r\n]/.test(part) || t.paste.body.length + part.length > PASTE_KEEP;
        if (!t.paste.nl) t.paste.body += part;
        if (e < 0) return out;
        out += t.paste.nl ? '\x00' : t.paste.body; t.paste = null; d = d.slice(e + 6);
      } else {
        const b = d.indexOf('\x1b[200~');
        if (b < 0) return out + d.replace(/\x1b\[201~/g, '');
        out += d.slice(0, b); t.paste = { body: '', nl: false }; d = d.slice(b + 6);
      }
    }
  }
  // 使用者送出了開新 session 的指令。caps.sessionFileOn='firstMessage'（codex：/clear 後要到下一句送出才建立新 rollout，Q9a）
  // 走 _watchNewSession：現在先拍快照、閒置不計時，下一次送出才重拍並起算逾時、排除舊 id（AC3.4）；其他 agent（claude）照舊 _beginClearWatch。
  // 在 write() 的路徑上：store 用 ?. 取（沒有就不綁），_snapshot 自己接住 snapshot 的同步拋錯（#90）
  _newSessionLine(t) {
    const ad = this._adapter(t);
    if (ad?.caps?.sessionFileOn !== 'firstMessage') { this._beginClearWatch(t); return; }
    // 還沒綁到存檔就 /clear（sessionId 仍是 null）＝其實還是第一次綁定：reason 'bind'（前端不提示）
    this._watchNewSession(t, { snap: this._snapshot(ad.store, t.cwd), armed: false, from: t.sessionId, reason: t.sessionId ? 'clear' : 'bind' });
  }
  // 終端的 agent 的 adapter／SessionStore（t.agent 沒記＝LEGACY_AGENT）
  _adapter(t) { return agents.get(t.agent || agents.LEGACY_AGENT); }
  _store(t) {
    const s = this._adapter(t)?.store;
    if (!s) throw new Error(`這個終端的 agent 沒有 SessionStore：${t.agent}`);
    return s;
  }
  _beginClearWatch(t) {
    this._stopClearWatch(t);
    t.clearedFrom = t.sessionId; t.clearAt = Date.now();
    // 快照「/clear 當下已存在的檔」：之後才出現的才算候選（比看建立時間可靠）。store.snapshot 不拋錯（讀不到＝空快照）
    t.clearSnapshot = null;
    // store 出錯（沒有 store、同步拋錯、reject）一律只記 log：這裡在 write() 的路徑上，也跑在計時器裡，
    // 拋出去會變成 WS 處理中的例外或 unhandled rejection，讓 cc web（純 Node）整個結束（#90）
    let logged = false;
    const warn = (e) => { if (!logged) { logged = true; console.warn('[cc] /clear 重綁時 SessionStore 出錯（這次不重綁）：', e?.message || e); } };
    try { Promise.resolve(this._store(t).snapshot(t.cwd)).then((s) => { t.clearSnapshot = s; }, warn); }
    catch (e) { warn(e); this._stopClearWatch(t); return; }
    const tick = async () => {
      if (!t.clearedFrom) return;
      if (Date.now() - t.clearAt > CLEAR_REBIND_MS) { this._stopClearWatch(t); return; }
      let cand = null;
      try { cand = await this._findNewSession(t); } catch (e) { warn(e); } // 照常重試到逾時（暫時性的錯也許下一秒就好）
      if (!t.clearedFrom) return; // 等的時候已由 _checkClearChild 依檔頭綁好（它會 _stopClearWatch）
      if (cand && this.bySession(cand)) cand = null; // 等的時候被別的分頁綁走了
      if (cand) {
        const old = t.clearedFrom; this._stopClearWatch(t);
        t.sessionId = cand; t.title = '';
        this.onEvent(t, { t: 'rebind', sessionId: cand, from: old });
        return;
      }
      t.clearTimer = setTimeout(tick, 1000);
    };
    t.clearTimer = setTimeout(tick, 800);
  }
  _stopClearWatch(t) { if (t.clearTimer) clearTimeout(t.clearTimer); t.clearTimer = null; t.clearedFrom = null; t.clearSnapshot = null; }

  // ── 找新冒出的存檔來綁定（R9，#83）：與上面 /clear 重綁（clearedFrom）分開的狀態 t.newWatch，claude 的 /clear 行為不變 ──
  // { store, from, reason, snap, seq, applied, until, timer, logged }
  //   閒置（until=0）：沒有計時器，多久都不逾時。使用者送出（裸 \r）→ 重拍快照、until=現在+rebindMs、開始每秒問 store
  //   armed：newSessionSince(cwd, snap) 裡第一個不是 from、沒被其他終端佔用的 → 設 sessionId、發 rebind（reason）；
  //          再送出不延長也不重拍（剛送出那句的檔可能已經在了）；逾時回到閒置，等下一次送出（不綁，側欄不列）
  // from／reason 讓 #84 的 codex /clear 重用（from＝舊 id）。store 出錯一律只記一次 log，不從 start()／write()／計時器拋出（#90）
  // 快照：store.snapshot 回 promise；codex 的在呼叫當下同步讀目錄，所以呼叫的時間點就是快照的時間點
  _snapshot(store, cwd) {
    if (!store) return null; // 沒有 store 的 adapter：不綁（側欄不列、關掉即消失），安靜跳過
    try { return { store, p: Promise.resolve(store.snapshot(cwd)) }; } catch (e) { return { store, err: e }; }
  }
  _watchNewSession(t, { snap, armed = false, from = null, reason = 'bind' }) {
    this._stopWatchNew(t);
    if (!snap) return;
    const w = t.newWatch = { store: snap.store, from, reason, snap: null, seq: 0, applied: 0, until: 0, timer: null, logged: false };
    this._applySnap(t, w, snap);
    if (armed) this._armWatch(t, w);
  }
  _watchWarn(w, e) { if (!w.logged) { w.logged = true; console.warn('[cc] 綁定新對話的存檔時 SessionStore 出錯（這次不綁）：', e?.message || e); } }
  _applySnap(t, w, snap) {
    if (snap.err) { this._watchWarn(w, snap.err); return; }
    const n = ++w.seq; // 晚拍的快照比早拍的新：先 resolve 的舊快照不可蓋掉
    snap.p.then((s) => { if (t.newWatch === w && n > w.applied) { w.snap = s; w.applied = n; } }, (e) => this._watchWarn(w, e));
  }
  _watchInput(t, d) {
    const w = t.newWatch;
    try {
      if (!isSubmit(d) || w.until) return; // 已在計時：逾時照第一次送出算（R9），不延長、不重拍
      this._applySnap(t, w, this._snapshot(w.store, t.cwd)); // 閒置 → 送出：這一刻已存在的檔都不是這句話開的
      this._armWatch(t, w);
    } catch (e) { this._watchWarn(w, e); }
  }
  _armWatch(t, w) {
    w.until = Date.now() + this.rebindMs;
    if (w.timer) return;
    const tick = async () => {
      w.timer = null;
      if (t.newWatch !== w) return;
      let cand = null;
      try { cand = await this._findWatched(t, w); } catch (e) { this._watchWarn(w, e); } // 照常重試到逾時
      if (t.newWatch !== w) return;
      if (cand) {
        this._stopWatchNew(t);
        t.sessionId = cand; t.title = '';
        this.onEvent(t, { t: 'rebind', sessionId: cand, from: w.from, reason: w.reason });
        return;
      }
      if (Date.now() > w.until) { w.until = 0; return; } // 逾時（送出後至少找過一次）：回到閒置，等下一次送出
      w.timer = setTimeout(tick, 1000);
    };
    w.timer = setTimeout(tick, 800);
  }
  async _findWatched(t, w) {
    if (!w.snap) return null;
    const list = await w.store.newSessionSince(t.cwd, w.snap);
    const bg = await bgSessions.keys(); // 背景工作（gemini -p）在同一個 cwd 留下的 session 不是這個分頁的（D24）
    // 「已被佔用」要在 await 之後才算：同時在等的另一個分頁可能剛綁走最早那一檔（從這裡到設定 sessionId 之間沒有 await，不會再被插隊）
    const owned = new Set([...this.terms.values()].filter((x) => x !== t && x.sessionId).map((x) => x.sessionId));
    const hit = list.find((c) => c.sessionId !== w.from && !owned.has(c.sessionId) && !bg.has(keyOf(w.store.agent, c.sessionId)));
    return hit ? hit.sessionId : null;
  }
  // agent 被停用（設定）：store 不在 activeStores 裡的分頁停止綁定監看，不再讀那個 agent 的存檔（server 的 storeWatch.sync 呼叫）
  dropNewSessionWatches(activeStores) { const keep = new Set(activeStores); for (const t of this.terms.values()) if (t.newWatch && !keep.has(t.newWatch.store)) this._stopWatchNew(t); }
  _stopWatchNew(t) { const w = t.newWatch; if (!w) return; if (w.timer) clearTimeout(w.timer); w.timer = null; t.newWatch = null; }

  // claude 自己換 session（continued-in）：之後的訊息都寫在新 id，不跟過去分頁會停在舊對話。
  // server 監看到 jsonl 寫入就呼叫（短時間多次寫入合併成一次檢查）。
  // agent＝這個檔屬於哪個 agent 的 store（server 的監看帶上；沒帶＝不限，測試用）
  noteFileChange(sessionId, agent) {
    for (const t of this.terms.values()) {
      if (!t.alive || t.sessionId !== sessionId || t.contTimer) continue;
      t.contTimer = setTimeout(() => { t.contTimer = null; this.followContinued(t).catch(() => {}); }, 400);
    }
    // 沒有終端接著的檔：可能是某個分頁 /clear 開出的新 session（store 有 clearedFrom 的 agent，目前只有 claude）。
    // 每個 id 只判定一次；檔案剛建、還沒寫到 derived-from 時不記，下次寫入再看
    if (!sessionId || this.clearSeen.has(sessionId) || this.clearChecks.has(sessionId) || this.bySession(sessionId)) return;
    const mine = (t) => t.alive && t.sessionId && (!agent || (t.agent || agents.LEGACY_AGENT) === agent) && this._adapter(t)?.store?.clearedFrom;
    if (![...this.terms.values()].some(mine)) return; // 別家 agent 的檔不去讀 claude 的存檔（停用的 agent 連讀都不讀，#112）
    const tm = setTimeout(() => {
      this.clearChecks.delete(sessionId);
      this._checkClearChild(sessionId, mine).catch((e) => this._clearWarn(e));
    }, 300);
    tm.unref?.();
    this.clearChecks.set(sessionId, tm);
  }
  // 新檔檔頭寫明是哪一筆 /clear 出來的（不管 /clear 是怎麼打的）：接著舊 id 的終端改綁到新檔。
  // 與 _beginClearWatch（追按鍵）同一種重綁：rebind 不帶 reason，前端提示與自動歸檔照舊
  // 新檔必須在舊 id 的分頁啟動之後才建立：分頁啟動前就有的（例：重開 App 後一個分頁開舊對話、另一個開它 /clear 出來的那筆，
  // 後者關掉時 claude 補寫收尾記錄）不是這個分頁 /clear 的，綁過去會讓分頁離開它真正在寫的檔，自動歸檔還會搬走那個檔
  async _checkClearChild(id, mine) {
    const tried = new Set(); let settled = true;
    for (const t of [...this.terms.values()]) {
      const store = mine(t) ? this._adapter(t).store : null;
      if (!store) continue;
      const k = `${store.agent}\0${t.cwd}`; if (tried.has(k)) continue; tried.add(k);
      const file = await store.fileOf(t.cwd, id);
      const r = file ? await store.clearedFrom(file) : null;
      if (!r) continue; // 不在這個 cwd
      if (!r.settled) { settled = false; continue; }
      if (!r.from) break;
      const st = await fs.promises.stat(file).catch(() => null);
      const born = st ? (st.birthtimeMs || st.ctimeMs) : 0;
      // 從這裡到改 sessionId 之間沒有 await：不會跟追按鍵的監看同時綁
      const p = [...this.terms.values()].find((x) => x.alive && x.sessionId === r.from && this._adapter(x)?.store === store);
      if (!p || this.bySession(id) || !(born >= p.startedAt)) break;
      this._stopClearWatch(p);
      p.sessionId = id; p.title = '';
      this.onEvent(p, { t: 'rebind', sessionId: id, from: r.from });
      break;
    }
    if (!settled) return;
    if (this.clearSeen.size >= 5000) this.clearSeen.clear();
    this.clearSeen.add(id);
  }
  _clearWarn(e) { if (!this._clearLogged) { this._clearLogged = true; console.warn('[cc] 依檔頭判斷 /clear 新檔時 SessionStore 出錯（這次不重綁）：', e?.message || e); } }
  async followContinued(t) {
    const store = this._store(t);
    const old = t.sessionId; let id = old;
    let file = await store.fileOf(t.cwd, id);
    for (let i = 0; i < 5 && file; i++) { // 可能連續接續好幾次，跟到最後一筆；新 session 的檔還沒出現就停在這裡
      const next = await store.follow(file);
      if (!next || next.sessionId === id || !next.file) break;
      id = next.sessionId; file = next.file;
    }
    if (id === old || !t.alive || t.sessionId !== old) return;
    this._stopClearWatch(t); // 這次換 session 不是 /clear 造成的，避免等一下又被 /clear 監看綁走
    t.sessionId = id; t.title = '';
    this.onEvent(t, { t: 'rebind', sessionId: id, from: old, reason: 'continued' });
  }
  // 候選：/clear 當下還不存在的檔（store 依建立時間排好）、不是舊 id、沒被其他終端佔用 → 取最早的
  async _findNewSession(t) {
    if (!t.clearSnapshot) return null;
    const owned = new Set([...this.terms.values()].filter((x) => x !== t).map((x) => x.sessionId));
    const store = this._store(t); const from = t.clearedFrom;
    for (const c of await store.newSessionSince(t.cwd, t.clearSnapshot)) {
      if (c.sessionId === from || owned.has(c.sessionId)) continue;
      // 檔頭寫明是別的 session /clear 出來的：是別的分頁的，不能搶
      const src = store.clearedFrom ? await store.clearedFrom(c.file) : null;
      if (src?.from && src.from !== from) continue;
      return c.sessionId;
    }
    return null;
  }
}

// 這次輸入有沒有「送出」：裸 \r（Enter）。\x1b\r（Alt+Enter）、Ctrl+J（\n）在 codex 是換行；bracketed paste 裡的換行不算（#83）
const isSubmit = (d) => String(d).replace(/\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)/g, '').replace(/\x1b\r/g, '').includes('\r');
// 這一行會開新 session 嗎（tui.newSessionCommands：args=true 時帶參數也算）
const isNewSessionLine = (line, tui) => ((tui && tui.newSessionCommands) || []).some((c) => line === c.cmd || (c.args && line.startsWith(c.cmd + ' ')));
const LIVE_KEYS = ['status', 'raw', 'name', 'nameSource']; // termInfo 的 live 只有這四欄（setLive，#145）
// agent／tui（#77）：前端依它決定送進 PTY 的按鍵與指令（tui-map.js），遠端前端拿同一份
const pub = (t) => ({ id: t.id, sessionId: t.sessionId, cwd: t.cwd, title: t.title, model: t.model, startedAt: t.startedAt, alive: t.alive, exitCode: t.exitCode, agent: t.agent, tui: t.tui ?? null, ...(t.authBlocked ? { authBlocked: true } : {}), ...(t.kind ? { kind: t.kind } : {}), ...(t.kind === 'shell' && t.pid ? { pid: t.pid } : {}), ...(t.specDev ? { specDev: t.specDev } : {}), ...(t.live ? { live: t.live } : {}) }); // live：有值才帶（#145）；pid：只有 Terminal（shell）帶，給資訊欄的 PID 分類，agent 終端的欄位不變；tui：null＝這個 agent 沒有 TuiProfile（與「舊 server 沒有這欄」分開，#90）
export { pub as termInfo };
