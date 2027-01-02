// features/spec/server/spec.js —需求 → Spec：原始需求跑六步流程，產出 6 Specs & Trace 寫進目標專案 docs/specs/。
// 引擎在 core/spec/（flow/ 需求流程、toolchain/ 工具鏈、report/ 報告；共用層與 *-cli.js 在根目錄）；紀錄存 ~/.claude/cc-client/spec/。進度用 WS { t:'spec', ev } 推送。
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../../../v2/core/paths.js';
import { openNote, revealNote } from '../../../v2/core/notes.js';
import { createStore } from '../../../v2/core/spec/store.js';
import { createEngine, STEPS, suggestTicketId, httpError } from '../../../v2/core/spec/flow/pipeline.js';
import { runClaude } from '../../../v2/core/spec/flow/claude.js';
import { assertBgRunner, bgUnsupported, noteResult, pickOnly } from '../../../v2/core/bgjobs.js';
import { gitInfo, shortHash } from '../../../v2/core/spec/git.js';
import * as gitQ from '../../../v2/core/spec/git.js';
import { detect, canRebase } from '../../../v2/core/spec/flow/rebase.js';
import { normalizeBrief } from '../../../v2/core/brief.js';
import { MODE_LABEL, askedLabel } from '../../../v2/core/spec/flow/render.js';
import { upsertSpecTicket, syncSpecTicket, setStatus as setIssueStatus, readDir as readIssues } from '../../../v2/core/issues.js';
import { gapReplies, allAnswered } from '../../../v2/core/spec/flow/gapsync.js';
import { runMetrics } from '../../../v2/web/js/spec-metrics-map.js'; // 純函式，前端也用同一份（T-019）
import { costSummary } from '../../../v2/web/js/spec-cost-map.js'; // 清單成本摘要，前端 ws 事件用同一份（T-039）
import { settings } from '../../../v2/core/settings.js';
import { registry } from '../../../v2/core/plugins.js';
import * as recent from '../../../v2/core/spec/recent.js';
import { readPrefix, writePrefix } from '../../../v2/core/spec/flow/prefix.js';
import { assemble, writeReport, sliceDir } from '../../../v2/core/spec/report/report.js';
import { ensureSliceAgent } from '../../../v2/core/spec/toolchain/agent.js';
import { cliPath } from '../../../v2/core/spec/cli-path.js';

const list = (a) => (Array.isArray(a) ? a : []);

// 用 AI 建議帶過的決策 → ISSUES.md 待確認題：原題的方案逐一列成「A …／B …」選項，並標出預設
// （選項裡的括號與斜線會被當成選項分隔，換成頓號；太長截斷，issues.js 只收 60 字內的代號選項）
const optText = (s) => { const t = String(s || '').replace(/[（）()]/g, ' ').replace(/\s*[／/]\s*/g, '、').replace(/\s+/g, ' ').trim(); return t.length > 50 ? t.slice(0, 49) + '…' : t; };
// 規格階段已照 AI 建議定案：直接寫成已回覆（「→ 答案（規格階段照 AI 建議定案）」），待辦收成一行、可按「改答案」推翻，不算要回覆的題
const SETTLED = '（規格階段照 AI 建議定案）';
const askLine = (run) => (d) => {
  const opts = list(list(run.questions).find((q) => q.id === d.q)?.options);
  if (opts.length < 2) return `${askedLabel(d)}${d.question}：照 AI 建議「${d.text}」（維持／要改）→ 維持${SETTLED}`;
  return `${askedLabel(d)}${d.question}（${opts.map((o) => `${o.key} ${optText(o.text)}`).join('／')}）→ ${d.choice || optText(d.text)}${SETTLED}`;
};

export const SPEC_DIR = path.join(DATA_DIR, 'spec');
const MODES = Object.keys(MODE_LABEL);

// ── 列表的落後欄位 drift（T-027 R7）────────────────────────────────
// 只快取 git 查詢結果（detect 的筆數與 hasTicketCommits），鍵是 project|HEAD|run.id|基準|spec 檔 mtime＋size：
// HEAD 前進或影響地圖改了（spec 檔被覆寫）就重算。canRebase 不進快取，每次依 run.dev 與 issueStatus 重算。
// 同一筆 run 只留最新一個鍵；值存 promise，並行的請求共用同一次計算。driftDeps.git 讓測試換成計數用的 spy
export const driftDeps = { git: gitQ };
const driftCache = new Map(); // key → Promise<{ base, paths, all, hasTicketCommits, detectOk, detectReason }>
const driftKeyOf = new Map(); // run.id → 目前的 key
const fileSig = (f) => { try { const st = fs.statSync(f); return `${st.mtimeMs}+${st.size}`; } catch { return 'none'; } };
const NO_DRIFT = (reason) => ({ base: null, paths: null, all: null, canRebase: false, reason });
async function driftGit(r, head) {
  const g = driftDeps.git, dir = r.input.project;
  const key = `${dir}|${head}|${r.id}|${r.result?.head || '-'}|${fileSig(r.result?.file)}`;
  const old = driftKeyOf.get(r.id);
  if (old !== key) { if (old) driftCache.delete(old); driftKeyOf.set(r.id, key); }
  if (!driftCache.has(key)) {
    const p = (async () => {
      const [d, h] = await Promise.all([detect(r, dir, { git: g, countsOnly: true }), g.hasTicketCommits(dir, r.input.ticketId)]);
      return { base: d.base, paths: d.paths ? d.paths.count : null, all: d.all ? d.all.count : null, hasTicketCommits: h, detectOk: d.ok, detectReason: d.reason };
    })();
    driftCache.set(key, p);
    p.catch(() => { if (driftCache.get(key) === p) driftCache.delete(key); });
  }
  return driftCache.get(key);
}
// 不能重審的原因：canRebase 的原因優先，沒有再放 detect 的（R7、R10）。非 git 專案例外：hasTicketCommits 在非 git 專案一定回 null，
// canRebase 會寫「查不到 commit 紀錄」，這裡改用 detect 的「非 git 專案」（AC9.2 面板要寫出非 git 專案；S4 GAP 自動套用）
const gateReason = (cr, d) => (d && !d.ok && d.reason === '非 git 專案' ? d.reason : cr.reason || (d && !d.ok ? d.reason : ''));
// heads：project → HEAD 完整 hash（null＝非 git 專案）的 promise，每次列表每個專案只查一次
async function driftOf(r, issueStatus, heads) {
  if (r.status !== 'done' || !r.result?.file) return NO_DRIFT(r.adjusting ? '調整中' : '還沒寫出 spec');
  try {
    const dir = r.input.project;
    if (!heads.has(dir)) heads.set(dir, driftDeps.git.resolveCommit(dir, 'HEAD'));
    const head = await heads.get(dir);
    const v = head ? await driftGit(r, head) : { base: null, paths: null, all: null, hasTicketCommits: null, detectOk: false, detectReason: '非 git 專案' };
    const cr = await canRebase(r, dir, issueStatus, { git: { hasTicketCommits: async () => v.hasTicketCommits } });
    return { base: v.base ? v.base.slice(0, 7) : null, paths: v.paths, all: v.all, canRebase: cr.ok && v.detectOk, reason: gateReason(cr, { ok: v.detectOk, reason: v.detectReason }) };
  } catch (e) { return NO_DRIFT(`偵測失敗：${e.message || e}`); }
}

// 正在寫 ISSUES.md 的 run（logTicket／syncTicket）；放模組層讓測試能模擬「還在寫」（T-027 AC10.5）
export const specLogging = new Set();
// 目前掛上的引擎（測試看 engine.active 用，T-027 AC22.1）
export const specEngineRef = { engine: null };
// logTicket／syncTicket 寫 ISSUES.md 的函式；放模組層讓測試換成可控制的替身（決定何時丟錯，T-039 AC3.7）
export const specTicketIO = { upsert: upsertSpecTicket, sync: syncSpecTicket };
// 會叫 AI 的動作：沒有能跑 spec 的 bg runner 時回 unsupported（重審的 judge／revise／rerun，T-027 R18）
const BG_ACTIONS = ['answer', 'continue', 'rerun', 'goal', 'cross', 'review', 'rebase-judge', 'rebase-revise', 'rebase-rerun'];

export default function mount(app, { broadcast }) {
  const store = createStore(SPEC_DIR);
  // 推播 run 時帶上列表同一份快取算的 drift（T-027 R7）。drift 要等 git，同一筆 run 的推播串成一條，維持送出順序
  const pushChain = new Map();
  function pushRun(run) {
    const prev = pushChain.get(run.id) || Promise.resolve();
    const next = prev.then(async () => {
      const statusOf = await issueStatuses([run]).catch(() => () => null);
      broadcast({ t: 'spec', ev: { type: 'run', run, drift: await driftOf(run, statusOf(run), new Map()) } });
    }).catch(() => broadcast({ t: 'spec', ev: { type: 'run', run } }));
    pushChain.set(run.id, next);
    next.finally(() => { if (pushChain.get(run.id) === next) pushChain.delete(run.id); });
  }
  // noSync：只換基準不升版，不碰 ISSUES.md（T-027 R10、AC10.2）
  const engine = createEngine({ store, runClaude, emit: (ev) => { if (ev.type === 'run') { pushRun(ev.run); if (!ev.noSync) logTicket(ev.run); } else broadcast({ t: 'spec', ev }); } });
  specEngineRef.engine = engine;
  engine.recover();
  watchCostFiles();

  // usage-cli 在工作台之外回填成本（只寫 runs/<id>/devcost.json）：監看這個檔，變了就把磁碟上最新的 run 推給開著的面板。
  // 引擎正在跑的 run 不推（磁碟版可能落後記憶體），它下一次存檔會經 mergeDevCost 帶上新成本。
  // 用輪詢 mtime（unref、每 1.5 秒）而不是 fs.watch：Windows 的遞迴監看即使 persistent:false 也會讓行程結束不了
  function watchCostFiles() {
    const runsDir = path.join(SPEC_DIR, 'runs');
    const seen = new Map(); // id → mtimeMs
    const scan = (push) => {
      let names = [];
      try { names = fs.readdirSync(runsDir); } catch { return; }
      for (const id of names) {
        if (!/^[\w-]+$/.test(id)) continue;
        let m;
        try { m = fs.statSync(path.join(runsDir, id, 'devcost.json')).mtimeMs; } catch { continue; }
        if (seen.get(id) === m) continue;
        seen.set(id, m);
        if (!push || engine.active.has(id)) continue;
        try { const run = engine.loadRun(id); if (run) pushRun(run); } catch { /* 讀不到就等下一次 */ }
      }
    };
    scan(false); // 啟動時既有的檔只記下 mtime，不推
    setInterval(() => scan(true), 1500).unref?.();
  }

  // spec 寫出後，在目標專案的 ISSUES.md 記一行 ticket（「接續與待辦」插件關著就不寫）。
  // 這時引擎已經做完最後一次存檔，這裡補上 result.issue 再存一次。
  const logging = specLogging;
  async function logTicket(run) {
    if (run.status !== 'done' || !run.result?.file || logging.has(run.id)) return;
    if (run.result.issue) return syncTicket(run);
    logging.add(run.id);
    try {
      if (!registry.switch(await settings.get(), 'handoff')) return; // 只看開關（B9）：與舊的 isOn 相同
      const spec = run.steps.spec.out || {};
      const asks = list(run.decisions).filter((d) => d.assumed).map(askLine(run));
      const r = await specTicketIO.upsert(run.input.project, {
        id: run.input.ticketId, title: spec.title || run.steps.classify?.out?.title, spec: path.relative(run.input.project, run.result.file),
        acCount: list(spec.acceptance).length, asks, unpassed: run.steps.spec.passed === false,
      });
      run.result.issue = r.skipped ? { skipped: r.skipped } : { id: r.id, created: r.created, file: r.file };
      store.mergeDevCost(run); store.saveRun(run);
      pushRun(run);
      if (!r.skipped) broadcast({ t: 'changed', what: 'issues' });
    } catch (e) {
      run.result.issue = { error: String(e.message || e) };
      store.mergeDevCost(run); store.saveRun(run);
    } finally { logging.delete(run.id); }
  }
  // 調整升版後同步那一行（T-018 R1）：版本欄＋這次調整新產生的未確認題；result.issue.version 記同步過的版本，同一版只做一次
  async function syncTicket(run) {
    const v = run.result.version, iss = run.result.issue;
    if (!v || v === 'v1' || iss.version === v) return;
    logging.add(run.id);
    try {
      let r;
      if (!registry.switch(await settings.get(), 'handoff')) r = { skipped: '接續與待辦插件關著，沒有同步 ISSUES.md' };
      else {
        const last = list(run.adjustments).at(-1);
        const ids = new Set(list(last?.decisions));
        const asks = list(run.decisions).filter((d) => d.assumed && ids.has(d.id)).map(askLine(run));
        r = await specTicketIO.sync(run.input.project, { id: run.input.ticketId, version: v, asks });
      }
      const { skipped, ...keep } = iss;
      run.result.issue = { ...keep, version: v, ...(r.skipped ? { skipped: r.skipped } : {}) };
      store.mergeDevCost(run); store.saveRun(run);
      pushRun(run);
      if (!r.skipped) broadcast({ t: 'changed', what: 'issues' });
    } catch (e) {
      run.result.issue = { ...iss, version: v, error: String(e.message || e) };
      store.mergeDevCost(run); store.saveRun(run);
    } finally { logging.delete(run.id); }
  }
  // 補寫：插件關著時跑完的 spec 沒記 ticket，之後打開插件要補上（啟動時與開 🧭 列清單時檢查；spec 檔已刪的不補）
  function backfillTickets() {
    for (const r of store.listRuns()) if (r.status === 'done' && r.result?.file && !r.result.issue && fs.existsSync(r.result.file)) logTicket(r);
  }
  backfillTickets();

  async function projectInfo(dir) {
    const d = String(dir || '').trim().replace(/^"(.*)"$/, '$1');
    if (!d || !path.isAbsolute(d)) throw httpError(400, '請給完整路徑（例如 C:\\Users\\...\\專案）');
    let real;
    try { real = fs.realpathSync(d); } catch { throw httpError(400, '找不到這個資料夾'); }
    if (!fs.statSync(real).isDirectory()) throw httpError(400, '這不是資料夾');
    const git = await gitInfo(real);
    let specs = [];
    try { specs = fs.readdirSync(path.join(real, 'docs', 'specs')).filter((n) => n.endsWith('.md')); } catch { /* */ }
    return { dir: real, name: path.basename(real), git, ticketId: suggestTicketId(real, { taken: takenIds(real) }), prefix: readPrefix(real), specs, owner: git.user || store.prefs().owner || '' };
  }

  // 同專案還沒移除的 run 用掉的編號（移除的 run 在 trash/，listRuns 不會列出）；路徑比對規則同前端 dirKey，不判斷平台
  const projKey = (p) => String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  const takenIds = (dir) => store.listRuns().filter((r) => projKey(r.input.project) === projKey(dir)).map((r) => r.input.ticketId);

  // 撞號：同專案 run、docs/specs 同編號開頭的檔、ISSUES.md 同編號且已連 spec 的那一行（沒連 spec 的待辦編號仍可拿來跑 spec）
  // 先做唯一的 await（讀 ISSUES.md），run 與檔案的同步檢查放在後面：檢查完到 engine.start 之間沒有 await，並行送出不會都通過
  async function assertFreeId(dir, ticketId) {
    const id = ticketId.toUpperCase();
    let hit = !!(await readIssues(dir))?.items.some((it) => it.id === id && it.spec);
    if (!hit) hit = takenIds(dir).some((t) => String(t || '').toUpperCase() === id);
    if (!hit) {
      let names = [];
      try { names = fs.readdirSync(path.join(dir, 'docs', 'specs')); } catch { /* */ }
      hit = names.some((n) => { const u = n.toUpperCase(); return u.startsWith(`${id}_`) || u.startsWith(`${id}.`); });
    }
    if (!hit) return;
    const next = suggestTicketId(dir, { taken: takenIds(dir) });
    throw Object.assign(httpError(409, `編號 ${id} 已經被用掉了，下一個可用編號是 ${next}`), { next });
  }

  // issueStatus：目標專案 ISSUES.md 同編號那一行的狀態（todo／doing／wait／done／cancel；沒有那一行是 null）
  // T-039 AC4.1：清單成本 costSummary 在 spec-cost-map.js（前端 ws 事件也用同一份算）
  const summary = (r, issueStatus = null, drift = null) => ({
    id: r.id, createdAt: r.createdAt, updatedAt: r.updatedAt, status: r.status, waiting: r.waiting,
    ticketId: r.input.ticketId, title: r.steps.classify?.out?.title || r.input.raw.slice(0, 30), project: r.input.project, mode: r.input.mode,
    file: r.result?.file || null, version: r.result?.version || null, adjusting: r.adjusting?.n || null,
    dev: r.dev?.at || null, issueStatus, metrics: runMetrics(r), // T-019：清單上方的指標彙總用
    cost: costSummary(r),
    ...(drift ? { drift } : {}), // T-027 R7：落後欄位
  });
  // 每個專案只讀一次 ISSUES.md（issues.js 以 mtime 快取）；同編號有多行時取第一行
  async function issueStatuses(runs) {
    const out = new Map();
    for (const dir of new Set(runs.map((r) => r.input.project))) {
      const m = new Map();
      for (const it of (await readIssues(dir).catch(() => null))?.items || []) if (!m.has(it.id)) m.set(it.id, it.status);
      out.set(dir, m);
    }
    return (r) => out.get(r.input.project)?.get(String(r.input.ticketId || '').toUpperCase()) ?? null;
  }

  // 引擎丟的 httpError 帶 status；其他錯誤當 500。一律回 { ok:false, error }；撞號的錯誤另帶 next（下一個可用編號）
  const wrap = (fn) => async (req, res) => {
    try { res.json({ ok: true, ...(await fn(req)) }); }
    catch (e) { if (e.unsupported) return res.json(bgUnsupported()); res.status(e.status || 500).json({ ok: false, error: String(e.message || e), ...(e.next ? { next: e.next } : {}) }); }
  };

  // *Cli：全自動開發的切片工具指令（用量表、組報告、切派工卡、preflight…），路徑由 core/spec 的 cliPath 在執行期組出（開發版與安裝版位置不同），斜線統一成 /
  const cli = Object.fromEntries(Object.entries({ usageCli: 'usage', reportCli: 'report', cardCli: 'card', preflightCli: 'preflight', evidenceCli: 'evidence', relatedCli: 'related', askCli: 'ask', commitCli: 'commit', finishCli: 'finish', prCli: 'pr', guardsCli: 'guards', shotUnityCli: 'shot-unity', verifyCli: 'verify', baselineCli: 'baseline' }).map(([k, n]) => [k, cliPath(n)]));
  // sliceAgent：全自動開發派工用的自訂子代理（CC-95 ⑥），裝不了是 null
  app.get('/api/spec/meta', wrap(() => ({ steps: STEPS, modes: MODE_LABEL, prefs: store.prefs(), mock: !!process.env.SP_CLAUDE_BIN, dir: SPEC_DIR, ...cli, sliceAgent: ensureSliceAgent() })));
  app.get('/api/spec/project', wrap(async (req) => ({ info: await projectInfo(req.query.dir) })));
  // ?drift=0：不算落後欄位（每筆要跑 git），給面板先畫出來；完整那份前端再背景補
  app.get('/api/spec/runs', wrap(async (req) => {
    backfillTickets();
    const runs = store.listRuns(), statusOf = await issueStatuses(runs), heads = new Map();
    const drifts = req.query.drift === '0' ? [] : await Promise.all(runs.map((r) => driftOf(r, statusOf(r), heads)));
    return { runs: runs.map((r, i) => summary(r, statusOf(r), drifts[i])) };
  }));

  app.post('/api/spec/runs', wrap(async (req) => {
    const bg = await assertBgRunner('spec'); // 沒有 runner 做得到 → { ok:false, unsupported:true }，不建紀錄；有退路時回應帶 note
    const b = req.body || {};
    const raw = String(b.raw || '').trim();
    if (!raw) throw httpError(400, '請先輸入原始需求');
    if (raw.length > 50000) throw httpError(400, '需求原文太長（上限 5 萬字）');
    // 從上一段帶來的 brief（T-007 R9）：先驗證再建紀錄，無效就 400、不佔編號
    let brief;
    if (b.brief !== undefined && b.brief !== null) { try { brief = normalizeBrief(b.brief); } catch (e) { throw httpError(400, String(e.message || e)); } }
    // 交叉審查（T-014 R4）：第二家要已啟用、做得到需求規格、和主 AI 不同家；不合法就 400，不佔編號、不動 prefs
    let cross;
    if (b.cross !== undefined && b.cross !== null) {
      const agent = String(b.cross?.agent || '');
      if (!/^[a-z][\w-]{0,30}$/.test(agent)) throw httpError(400, '第二審查者的名稱不對');
      if (agent === bg.agent) throw httpError(400, '第二審查者不能和主 AI 同一家');
      if (!pickOnly('spec', await settings.get(), agent)) throw httpError(400, '第二審查者沒有啟用，或做不到需求規格這項背景工作');
      cross = { agent, primary: bg.agent };
    }
    const proj = await projectInfo(b.project);
    const mode = MODES.includes(b.mode) ? b.mode : 'gate';
    const model = /^[\w.[\]-]{1,60}$/.test(String(b.model || '')) ? String(b.model) : 'default';
    // 追問輪數上限（T-015 R2b）：1～30 的整數才收並記進 prefs；沒帶或不合法用預設 8、prefs 不寫。舊的審查輪數（maxReviewRounds）不再讀
    const rounds = Number.isInteger(b.maxAskRounds) && b.maxAskRounds >= 1 && b.maxAskRounds <= 30 ? b.maxAskRounds : undefined;
    const ticketId = String(b.ticketId || '').trim() || proj.ticketId;
    if (!/^[A-Za-z0-9][\w-]{0,30}$/.test(ticketId)) throw httpError(400, '編號只能用英數字、- 和 _（例如 T-001、CC-18）');
    await assertFreeId(proj.dir, ticketId);
    const src = b.source || {};
    const source = { who: String(src.who || '').trim().slice(0, 60), when: String(src.when || '').trim().slice(0, 40), channel: String(src.channel || '').trim().slice(0, 40) };
    const owner = String(b.owner || '').trim().slice(0, 40) || proj.owner;
    // 有勾交叉審查才記住這次選的第二家（T-014 R2、D8）；沒勾不動
    const review = ['simple', 'standard', 'detail'].includes(b.review) ? b.review : 'standard'; // CC-69 審查深度
    const prefs = store.setPrefs({ ...recent.touch(store.prefs(), proj.dir), mode, model, owner, review, ...(rounds ? { maxAskRounds: rounds } : {}), ...(cross ? { crossAgent: cross.agent } : {}) });
    return noteResult({ run: engine.start({ raw, source, project: proj.dir, ticketId, mode, model, owner, brief, review, ...(rounds ? { maxAskRounds: rounds } : {}), ...(cross ? { cross } : {}) }), prefs }, bg.note);
  }));
  // 最近專案 chip 的右鍵選單（T-008）：{ dir, action:'remove'|'pin'|'unpin' }，dir 不在任一清單或動作不合法回 400
  app.post('/api/spec/prefs/recent', wrap((req) => ({ prefs: store.setPrefs(recent.act(store.prefs(), req.body || {})) })));

  // 專案編號前綴（CC-49）：寫進目標專案的 docs/specs/.ticket-prefix；prefix＝'' 是清空（寫成空檔）。dir 驗證同送出 run（projectInfo）
  app.post('/api/spec/prefix', wrap(async (req) => { const b = req.body || {}; return { prefix: writePrefix((await projectInfo(b.dir)).dir, b.prefix) }; }));

  // 開發對話寫在 spec 同資料夾的 <編號>_報告.html（同 core/notes.js 的 reportOf）
  const reportFile = (run) => (run?.result?.file ? path.join(path.dirname(run.result.file), `${run.input.ticketId}_報告.html`) : null);
  // 已有切片 JSON（<編號>_evidence/slices/）就算有報告：開啟前照最新 JSON 重組，開發中也能看；重組失敗照舊開現有的檔（CC-95 ①）
  const hasSlices = (run) => !!run?.result?.file && fs.existsSync(sliceDir(path.dirname(run.result.file), run.input.ticketId));
  const rebuildReport = (run) => {
    if (!hasSlices(run)) return;
    try { const rp = reportFile(run); writeReport(rp, assemble(rp, run.steps?.spec?.out || null).html); } catch { /* fail-open：保留現有報告 */ }
  };

  app.get('/api/spec/runs/:id', wrap(async (req) => {
    const run = engine.loadRun(req.params.id); // 打開面板＝載入 run：殘留的判讀中改成「判讀中斷」（T-027 R22）
    if (!run) throw httpError(404, '找不到這筆執行紀錄');
    // gaps：待辦裡已回覆、還沒寫回 spec 的缺口數（T-018 R3，結果面板用）；讀不到 ISSUES.md 就是 0
    let gaps = 0;
    if (run.status === 'done' && run.result?.file) {
      const item = (await readIssues(run.input.project).catch(() => null))?.items.find((it) => it.id === String(run.input.ticketId || '').toUpperCase());
      gaps = gapReplies(item, run.decisions).length;
    }
    const rp = reportFile(run);
    return { run, gaps, report: !!rp && (fs.existsSync(rp) || hasSlices(run)) };
  }));

  app.post('/api/spec/runs/:id/:action', wrap(async (req) => {
    const { id, action } = req.params, b = req.body || {};
    if (BG_ACTIONS.includes(action)) await assertBgRunner('spec'); // 這幾個會跑下一步或叫 AI
    if (action === 'answer') return { run: engine.answer(id, b) };
    if (action === 'cross') return { run: engine.crossChoice(id, b.choice) }; // 交叉審查的第二家失敗：off｜retry（T-014 R8）
    if (action === 'review') return { run: engine.reviewChoice(id, { choice: b.choice, note: b.note }) }; // 第 5 步到上限沒過：again｜write（T-024 R5）
    if (action === 'continue') return { run: engine.cont(id, b) };
    if (action === 'rerun') return { run: engine.rerun(id, b) };
    if (action === 'cancel') return { run: engine.cancel(id) };
    if (action === 'goal') {
      // 更正目標（T-007 R3）：已完成的會走調整，同 adjust 要等 ISSUES.md 寫完
      if (logging.has(id)) throw httpError(409, '還在寫 ISSUES.md，稍後再試');
      return { run: engine.correctGoal(id, b) };
    }
    if (action === 'adjust') {
      // logTicket 會拿 emit 當下的 run 物件存檔：這時開始調整，兩份 run 會互相覆寫
      if (logging.has(id)) throw httpError(409, '還在寫 ISSUES.md，稍後再試');
      return { run: engine.adjust(id, b) };
    }
    if (action === 'writeback') {
      // 把待辦裡的缺口回覆寫回 spec（T-018 R3、R4）。先改 ISSUES.md 狀態再寫回：寫回存檔會觸發同步版本欄，兩邊不要同時改 ISSUES.md
      const run = store.loadRun(id);
      if (!run) throw httpError(404, '找不到這筆執行紀錄');
      if (run.rebase?.status === 'running') throw httpError(409, '判讀中'); // T-027 R22
      if (run.status !== 'done' || run.adjusting || engine.active.has(id) || logging.has(id)) throw httpError(409, '只有已完成、沒有在執行或調整的 spec 才能寫回');
      const item = (await readIssues(run.input.project))?.items.find((it) => it.id === String(run.input.ticketId || '').toUpperCase());
      const replies = gapReplies(item, run.decisions);
      if (!replies.length) throw httpError(400, '沒有新的缺口回覆');
      if (item.status === 'wait' && allAnswered(item)) { await setIssueStatus(run.input.project, item.id, 'todo'); broadcast({ t: 'changed', what: 'issues' }); }
      return { run: await engine.writeback(id, replies) };
    }
    if (action === 'drift') {
      // 重審面板用的偵測（T-027 R18）：不叫 AI、不寫 run.json。sinceJudge 只在判讀 done 時算 rebase.to..HEAD 的筆數
      const run = store.loadRun(id);
      if (!run) throw httpError(404, '找不到這筆執行紀錄');
      const dir = run.input.project;
      const [d, statusOf] = await Promise.all([detect(run, dir), issueStatuses([run])]);
      const cr = await canRebase(run, dir, statusOf(run));
      let sinceJudge = null;
      if (run.rebase?.status === 'done' && run.rebase.to) { const l = await gitQ.logSince(dir, run.rebase.to); sinceJudge = l ? l.length : null; }
      return { detect: d, canRebase: { ok: cr.ok, reason: gateReason(cr, d) }, sinceJudge };
    }
    if (action === 'rebase-only') {
      // 無漂移時只換基準（T-027 R10）：守門比照 writeback，再於伺服器端重新偵測；影響路徑有 commit 就要 AI 判讀，不能只換基準。
      // 例外：判讀完成且建議只換基準（每條不受影響、沒有新衝突）時照判讀範圍換到判讀時的 HEAD，判讀後的新 commit 不算進去
      const run = store.loadRun(id);
      if (!run) throw httpError(404, '找不到這筆執行紀錄');
      if (run.rebase?.status === 'running') throw httpError(409, '判讀中');
      if (run.status !== 'done' || run.adjusting || engine.active.has(id) || logging.has(id)) throw httpError(409, '只有已完成、沒有在執行或調整的 spec 才能只換基準');
      const dir = run.input.project;
      const [d, statusOf] = await Promise.all([detect(run, dir), issueStatuses([run])]);
      const cr = await canRebase(run, dir, statusOf(run));
      if (!cr.ok || !d.ok) throw httpError(409, gateReason(cr, d));
      const judged = run.rebase?.status === 'done' && run.rebase.suggest === 'none' && !!run.rebase.to;
      if (!judged && d.paths.count > 0) throw httpError(409, `影響路徑有 ${d.paths.count} 筆 commit，需要 AI 判讀`);
      if (logging.has(id) || engine.active.has(id)) throw httpError(409, '只有已完成、沒有在執行或調整的 spec 才能只換基準'); // 偵測期間狀態變了
      const base = judged ? run.rebase.from : d.base, head = judged ? run.rebase.to : d.head;
      return { run: engine.rebaseOnly(id, { base, head, head7: (await shortHash(dir, head)) || head.slice(0, 7), judged }) };
    }
    if (action === 'rebase-judge') {
      // AI 重審判讀（T-027 R12、R18、R22）：守門同 rebase-only；開始前重算 canRebase 與 detect.ok。
      // run.rebase 不存在或是 error／cancelled／done／applied 都可以（會整個覆蓋）；只有人按了才會到這裡，沒有任何自動判讀（R19）
      const run = store.loadRun(id);
      if (!run) throw httpError(404, '找不到這筆執行紀錄');
      if (run.rebase?.status === 'running') throw httpError(409, '判讀中');
      const busy = () => run.status !== 'done' || run.adjusting || engine.active.has(id) || logging.has(id);
      if (busy()) throw httpError(409, '只有已完成、沒有在執行或調整的 spec 才能重審');
      const dir = run.input.project;
      const [d, statusOf] = await Promise.all([detect(run, dir), issueStatuses([run])]);
      const cr = await canRebase(run, dir, statusOf(run));
      if (!cr.ok || !d.ok) throw httpError(409, gateReason(cr, d));
      if (busy()) throw httpError(409, '只有已完成、沒有在執行或調整的 spec 才能重審'); // 偵測期間狀態變了
      return { run: engine.rebaseJudge(id, { detect: d }) };
    }
    if (action === 'rebase-revise' || action === 'rebase-rerun') {
      // 套用判讀（T-027 R15、R17）：守門同 R18（判讀中、非 done、調整中、engine 佔用、logging），只收判讀完成（done；applied 不能再套用），
      // 開始前重算 canRebase（hasTicketCommits＋run.dev＋issueStatus），不能重審回 409 帶原因
      const run = store.loadRun(id);
      if (!run) throw httpError(404, '找不到這筆執行紀錄');
      if (run.rebase?.status === 'running') throw httpError(409, '判讀中');
      const busy = () => run.status !== 'done' || run.adjusting || engine.active.has(id) || logging.has(id);
      if (busy()) throw httpError(409, '只有已完成、沒有在執行或調整的 spec 才能套用判讀');
      if (run.rebase?.status !== 'done') throw httpError(409, run.rebase?.status === 'applied' ? '這份判讀已經套用過' : '沒有完成的判讀');
      const statusOf = await issueStatuses([run]);
      const cr = await canRebase(run, run.input.project, statusOf(run));
      if (!cr.ok) throw httpError(409, cr.reason);
      if (logging.has(id) || engine.active.has(id)) throw httpError(409, '只有已完成、沒有在執行或調整的 spec 才能套用判讀'); // 查 git 期間狀態變了
      return { run: action === 'rebase-revise' ? engine.rebaseRevise(id) : engine.rebaseRerun(id) }; // 整份重跑接到 adjust full（R17）
    }
    if (action === 'rebase-cancel') {
      // 取消判讀（R18）：判讀正在跑就 abort；引擎沒在跑這個 run（殘留的 running）就直接設成 cancelled。不先修殘留狀態
      return { run: engine.rebaseCancel(id) };
    }
    if (action === 'dev') {
      // 按下「開新對話照 spec 開發」：記下開發時間（第一次為準）。執行中整份 run 會被引擎寫回，所以只接受沒在跑的 done
      const run = store.loadRun(id);
      if (!run) throw httpError(404, '找不到這筆執行紀錄');
      if (run.rebase?.status === 'running') throw httpError(409, '判讀中'); // T-027 R22
      if (run.status !== 'done' || engine.active.has(id) || logging.has(id)) throw httpError(409, '只有已完成、沒有在執行的 spec 才能標成開發中');
      if (!run.dev) {
        run.dev = { at: new Date().toISOString() };
        store.mergeDevCost(run); store.saveRun(run);
        pushRun(run);
      }
      return {};
    }
    if (action === 'remove') {
      if (engine.active.has(id)) throw httpError(409, '這筆還在執行中，先停止再移除');
      if (!store.removeRun(id, { withFile: b.withFile === true })) throw httpError(404, '找不到這筆執行紀錄');
      return {};
    }
    if (action === 'open') {
      const run = store.loadRun(id), f = run?.result?.file;
      if (!f || !fs.existsSync(f)) throw httpError(404, '找不到輸出的檔案');
      if (b.what === 'report') {
        const rp = reportFile(run);
        rebuildReport(run);
        if (!fs.existsSync(rp)) throw httpError(404, '還沒有報告：開發對話做完第一個切片後才會產生');
        await openNote(rp);
      } else if (b.what !== 'folder') await openNote(f);
      else { const r = revealNote(f); if (!r.ok) throw httpError(501, r.error); }
      return {};
    }
    throw httpError(404, '沒有這個動作');
  }));
}
