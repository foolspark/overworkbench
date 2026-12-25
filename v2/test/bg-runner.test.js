// T-002 #113（S12）：背景工作在 claude 上的 spawn 基準快照（spec AC10.1、B10：runner seam 零差異的唯一證據）。
// 依序觸發附錄 B1 的 10 項背景工作（含各自的分支：右鍵／自動命名、toolModel 有值／default、haiku／sonnet、
// spec 不給工具／唯讀、一次問完有／沒有專案），全部走真的 HTTP／WS 路由；攔下 child_process.spawn（照樣交給假 claude 執行，
// 讓每條路徑跑完），只記 bin、argv、cwd、env（與 process.env 的差異）、stdin，正規化（拋棄式路徑、隨機 id → 佔位字）
// 後與 bg-runner.snap.json 逐欄比對。spawn 的其他選項（detached、stdio、windowsHide）刻意不記：不屬於 AC10.1。
// 這份測試不 import 任何背景工作的內部模組，改 runner 前後是同一份；基準在改動前錄，之後一個字都不能動。
// 重錄基準（只有刻意改變背景工作的 spawn 時才做）：CC_SNAPSHOT_UPDATE=1 node --test v2/test/bg-runner.test.js
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const SNAP = fileURLToPath(new URL('./bg-runner.snap.json', import.meta.url));
const APP = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '');
const SPEC_FAKE = fileURLToPath(new URL('./spec-fake-claude.js', import.meta.url)); // SP_CLAUDE_BIN：spec 與一次問完
const FAKE_CODEX = fileURLToPath(new URL('./fake-codex.cjs', import.meta.url));     // 自動命名要一筆剛綁定的 codex 對話
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-bgrun-'));
const CCH = path.join(ROOT, 'cc');
const UH = path.join(ROOT, 'home');
const CODEX_HOME = path.join(ROOT, 'codex-home');
const BIN = path.join(ROOT, 'bin', 'claude'); // CC_CLAUDE_BIN：1～8 項的 claude -p
const REPLY = path.join(ROOT, 'reply.txt');   // 假 claude 這一次要回的 result（每個情境前寫好）
const PROJ = path.join(ROOT, 'work', 'proj');
const REPO = path.join(ROOT, 'work', 'repo');
const CX = [path.join(ROOT, 'work', 'cx1'), path.join(ROOT, 'work', 'cx2')];
for (const d of [CCH, UH, path.join(CODEX_HOME, 'sessions'), path.dirname(BIN), PROJ, REPO, ...CX]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(BIN, `#!/usr/bin/env node
let s = ''; process.stdin.on('data', (d) => { s += d; }); process.stdin.on('end', () => {
  const result = require('node:fs').readFileSync(process.env.FAKE_BG_REPLY, 'utf8');
  process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result }) + '\\n');
});
`, { mode: 0o755 });

process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CCH;
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = BIN;
process.env.SP_CLAUDE_BIN = SPEC_FAKE;
process.env.FAKE_DELAY = '0';
process.env.FAKE_BG_REPLY = REPLY;
process.env.CODEX_HOME = CODEX_HOME;
process.env.CC_CODEX_BIN = FAKE_CODEX;
for (const k of Object.keys(process.env)) if (k.startsWith('FAKE_CODEX_') || k === 'FAKE_FAIL' || k === 'FAKE_GAPS' || k === 'FAKE_GAPS_EVERY' || k === 'FAKE_GAPS_UNTIL' || k === 'FAKE_STALE_VER' || k === 'FAKE_EASY' || k === 'FAKE_ARGS_LOG') delete process.env[k];
// 從上層 claude session 繼承的身分變數、各家憑證變數：背景工作現在原樣繼承（env 差異為空），runner 之後也不能動（AC13.1 的前提）
for (const k of ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT']) process.env[k] = 'from-parent';
for (const k of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY', 'GEMINI_API_KEY']) process.env[k] = 'fake-' + k.toLowerCase();

// ── 正規化 ──
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const CL = { id: '11311311-0000-4000-8000-000000000001', cwd: PROJ };  // 右鍵命名、萃取知識、視覺化
const CL_REPO = { id: '11311311-0000-4000-8000-000000000002', cwd: REPO }; // 讓 REPO 成為已知的專案目錄（整理 commit）
const NAMED = { [CL.id]: '<SID>', [CL_REPO.id]: '<SID_REPO>' };
const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
// 原樣與 realpath（macOS 的 /var → /private/var）兩種寫法都換；長的先換，免得 /private/var/… 先被 /var/… 吃掉一段
const PREFIX = [[process.execPath, '<NODE>'], [CCH, '<CC_HOME>'], [UH, '<HOME>'], [ROOT, '<TMP>'], [APP, '<APP>'], [os.tmpdir(), '<OS_TMP>']]
  .flatMap(([p, tag]) => [[p, tag], [real(p), tag]]).sort((a, b) => b[0].length - a[0].length);
function normStr(s) {
  let out = String(s);
  for (const [p, tag] of PREFIX) for (const v of new Set([p, p.replace(/\\/g, '/')])) out = out.split(v).join(tag);
  out = out.replace(UUID_RE, (u) => NAMED[u.toLowerCase()] || '<UUID>');
  out = out.replace(/cc-reorg-[A-Za-z0-9]{6}/g, 'cc-reorg-<RAND>').replace(/cc-harvest-[0-9a-f]{8}/g, 'cc-harvest-<RAND>');
  if (/^<[A-Z_]+>/.test(out) && !out.includes('"') && !out.includes('\n')) out = out.replace(/\\/g, '/'); // 純路徑：Windows 的反斜線統一
  return out;
}
function envDiff(env) {
  const removed = Object.keys(process.env).filter((k) => !(k in env)).sort();
  const added = {};
  for (const k of Object.keys(env).sort()) if (process.env[k] !== env[k]) added[k] = normStr(env[k]);
  return { removed, added };
}

// ── 攔 spawn：照樣執行（假 claude 回結果），記下給假 claude 的那幾次 ──
const calls = [];
{
  const require = createRequire(import.meta.url);
  const cp = require('node:child_process');
  const orig = cp.spawn;
  cp.spawn = function (cmd, args = [], opts = {}) {
    const child = orig.call(this, cmd, args, opts);
    const ours = cmd === BIN || (cmd === process.execPath && args[0] === SPEC_FAKE);
    if (ours && args.includes('-p')) {
      const rec = { bin: cmd, args: [...args], cwd: opts.cwd === undefined ? '<INHERIT>' : opts.cwd, env: envDiff(opts.env || process.env), stdin: '' };
      calls.push(rec);
      const s = child.stdin;
      if (s) {
        const add = (d) => { if (d != null && typeof d !== 'function') rec.stdin += Buffer.isBuffer(d) ? d.toString('utf8') : String(d); };
        const w = s.write.bind(s), e = s.end.bind(s);
        s.write = (d, ...r) => { add(d); return w(d, ...r); };
        s.end = (d, ...r) => { add(d); return e(d, ...r); };
      }
    }
    return child;
  };
  syncBuiltinESMExports();
}

// ── fixtures ──
function writeConv({ id, cwd }, extra = []) {
  const dir = path.join(CCH, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const rows = [
    { type: 'user', sessionId: id, cwd, timestamp: '2026-11-19T00:00:00Z', message: { role: 'user', content: '請幫我整理部署流程的筆記' } },
    { type: 'assistant', sessionId: id, cwd, timestamp: '2026-11-19T00:00:05Z', message: { role: 'assistant', content: [{ type: 'text', text: '好的，我寫在 deploy.md。' }] } },
    ...extra,
  ];
  fs.writeFileSync(path.join(dir, id + '.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}
const NOTE_MD = path.join(PROJ, 'deploy.md');
const gitIn = (dir, args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_DATE: '2026-11-19T00:00:00Z', GIT_COMMITTER_DATE: '2026-11-19T00:00:00Z' } });

let srv, port, base, H;
const post = (p, b) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b || {}) }).then((r) => r.json());
const get = (p) => fetch(base + p, { headers: H }).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, what = '條件') { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(50); } throw new Error('等不到：' + what); }
const jobDone = (id) => until(async () => { const j = (await get('/api/jobs')).jobs.find((x) => x.id === id); return j && j.status !== 'running' && j; }, 15000, 'job ' + id);

function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  const got = []; const waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); got.push(m); for (const w of [...waiters]) if (w.fn(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } });
  return {
    ready: new Promise((r) => ws.once('open', r)), send: (m) => ws.send(JSON.stringify(m)),
    next: (fn, ms = 15000) => new Promise((resolve, reject) => { const hit = got.find(fn); if (hit) return resolve(hit); waiters.push({ fn, resolve }); setTimeout(() => reject(new Error('等不到訊息：' + JSON.stringify(got.slice(-4)))), ms).unref(); }),
    close: () => new Promise((r) => { ws.once('close', r); ws.close(); }),
  };
}

before(async () => {
  fs.writeFileSync(NOTE_MD, '# 部署流程\n\n1. 建置\n2. 上傳\n3. 重啟服務\n');
  writeConv(CL, [{ type: 'assistant', sessionId: CL.id, cwd: PROJ, timestamp: '2026-11-19T00:00:06Z', message: { content: [{ type: 'tool_use', id: 'toolu_snap_1', name: 'Write', input: { file_path: NOTE_MD } }] } }]);
  writeConv(CL_REPO);
  gitIn(REPO, ['init', '-q', '-b', 'main']);
  gitIn(REPO, ['config', 'user.email', 'test@example.com']); gitIn(REPO, ['config', 'user.name', 'Test']); gitIn(REPO, ['config', 'commit.gpgsign', 'false']);
  const commit = (n) => { fs.writeFileSync(path.join(REPO, n + '.txt'), n + '\n'); gitIn(REPO, ['add', n + '.txt']); gitIn(REPO, ['commit', '-q', '-m', 'add ' + n]); };
  commit('a'); // 已發布的一筆（推到拋棄式 bare remote），之後兩筆是還沒發布的
  const bare = path.join(ROOT, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', bare], { stdio: 'pipe' });
  gitIn(REPO, ['remote', 'add', 'origin', bare]); gitIn(REPO, ['push', '-q', 'origin', 'main']);
  commit('b'); commit('c');
  fs.mkdirSync(path.join(CCH, 'tech-kb'), { recursive: true });
  fs.writeFileSync(path.join(CCH, 'tech-kb', '部署流程_技術筆記.md'), '---\ntitle: 部署流程\n---\n\n建置、上傳、重啟的注意事項。\n');
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  port = new URL(srv.url).port; base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  const plugins = Object.fromEntries(['vibe', 'themes', 'spec', 'grill', 'devflow', 'knowledge', 'notes', 'feedback'].map((k) => [k, true]));
  assert.equal((await post('/api/settings', { plugins, agents: { codex: { enabled: true } } })).ok, true);
  assert.equal((await post('/api/agents/detect', { id: 'codex' })).result.ok, true);
  await get('/api/conversations?fresh=1');
});
after(async () => { await srv?.shutdown({ waitPty: true }); try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

const results = {};
// 一個情境：寫好假 claude 的回覆 → 觸發 → 等它跑完 → 這段期間的 spawn 正規化後收進 results
async function snapCase(name, reply, trigger, n = 1) {
  fs.writeFileSync(REPLY, reply);
  const at = calls.length;
  await trigger();
  await until(() => calls.length >= at + n, 15000, name + ' 的 spawn');
  await sleep(150); // 多出來的 spawn 也要被看到
  const got = calls.slice(at);
  assert.equal(got.length, n, `${name}：spawn ${n} 次`);
  results[name] = got.map((c) => ({ bin: normStr(c.bin), args: c.args.map(normStr), cwd: normStr(c.cwd), env: c.env, stdin: normStr(c.stdin) }));
}
const jobCase = (name, reply, req, ok = (j) => j.status === 'done') => snapCase(name, reply, async () => {
  const r = await req();
  assert.equal(r.ok, true, name + '：' + (r.error || ''));
  const j = await jobDone(r.job.id);
  assert.ok(ok(j), name + '：job ' + j.status + ' ' + (j.error || ''));
});
const setToolModel = async (m) => assert.equal((await post('/api/settings', { toolModel: m })).ok, true);

const seenJobs = new Set();
async function autoName(c, cwd, ref) {
  c.send({ t: 'start', ref, cols: 100, rows: 30, cwd, agent: 'codex' });
  const st = await c.next((m) => m.ref === ref);
  assert.equal(st.t, 'started', st.m);
  const tid = st.term.id;
  await c.next((m) => (m.t === 'out' || m.t === 'replay') && m.id === tid && /FAKE-CODEX/.test(m.d));
  c.send({ t: 'in', id: tid, d: '幫我寫一個排序函式\r' });
  const rb = await c.next((m) => m.t === 'rebind' && m.id === tid);
  assert.equal(rb.reason, 'bind');
  const job = await c.next((m) => m.t === 'job' && m.job.kind === 'autoname' && m.job.status !== 'running' && !seenJobs.has(m.job.id), 20000);
  seenJobs.add(job.job.id);
  assert.equal(job.job.status, 'done', job.job.error);
  c.send({ t: 'kill', id: tid });
}

test('AC10.1 基準：附錄 B1 的 10 項背景工作 spawn 的 bin／argv／cwd／env／stdin 與快照逐字相同', { skip: process.platform === 'win32' && '假 claude 是 shebang 腳本，Windows 執行不了' }, async () => {
  // 1 AI 命名：右鍵（haiku）與自動（toolModel；default＝不帶 --model）
  await jobCase('1-title/manual', '部署流程筆記', () => post(`/api/conversations/${CL.id}/autotitle`));
  const c = client(); await c.ready;
  await snapCase('1-title/auto-toolModel-sonnet', '自動取的標題', () => autoName(c, CX[0], 'auto1'));
  await setToolModel('default');
  await snapCase('1-title/auto-toolModel-default', '自動取的標題', () => autoName(c, CX[1], 'auto2'));
  await c.close();
  await setToolModel('sonnet');
  // 2 補技術筆記關鍵字（haiku）
  await jobCase('2-enrich', '{"keywords":["deploy","部署"],"summary":"部署的注意事項"}', () => post('/api/knowledge/enrich'));
  // 3 意見回報草稿（前端選 haiku／sonnet）
  for (const m of ['haiku', 'sonnet']) {
    await snapCase('3-feedback/' + m, '{"type":"bug","title":"按鈕沒反應","body":"按下去沒有反應"}', async () => {
      const r = await post('/api/feedback/draft', { text: '設定頁的按鈕按了沒反應', type: 'bug', model: m });
      assert.equal(r.ok, true, r.error);
    });
  }
  // 4 白話需求（前端選 haiku／sonnet）
  for (const m of ['haiku', 'sonnet']) {
    // T-007（AC7.2）：vibe 改成結構化輸出、走 SP_CLAUDE_BIN（spec-fake-claude.js 的［需求簡報］分支回 brief），這份回覆只留著和其他情境同形
    await snapCase('4-vibe/' + m, JSON.stringify({ schemaVersion: 1, goal: '匯出報表', background: '', do: [], dont: [], ac: [], proof: [], open: [] }), async () => {
      const r = await post('/api/vibe', { text: '我想要可以匯出報表', model: m });
      assert.equal(r.ok, true, r.error);
    });
  }
  // 5～8 用 toolModel 的工作：sonnet（預設）與 default（不帶 --model）各跑一次
  for (const tm of ['sonnet', 'default']) {
    await setToolModel(tm);
    fs.rmSync(NOTE_MD.replace(/\.md$/, '.html'), { force: true }); // 上一輪產的 html 會讓清單改列 html
    await jobCase('5-visualize/toolModel-' + tm, '<!doctype html><html><body>部署流程</body></html>', () => post(`/api/conversations/${CL.id}/notes/visualize`, { path: NOTE_MD }));
    await jobCase('6-aitheme/toolModel-' + tm, '{"name":"海洋","kind":"dark","base":"dark","mood":"深藍","sources":[],"colors":{}}', () => post('/api/themes/ai', { keyword: '海洋', apply: false }));
    await jobCase('7-reorganize/toolModel-' + tm, '沒有需要整理的', () => post('/api/git/reorganize', { dir: REPO }));
    await jobCase('8-harvest/toolModel-' + tm, '{"notes":[]}', () => post(`/api/conversations/${CL.id}/harvest`));
  }
  await setToolModel('sonnet');
  // 9 需求 → Spec：分類（不給工具）＋掃描（唯讀），model default 與指定各一次
  for (const m of ['default', 'opus']) {
    await snapCase('9-spec/model-' + m, '', async () => {
      // T-007 GAP-28（已自動套用 A）：同一個專案第二次送出 T-113 會被撞號檢查擋下（基準在撞號檢查之前錄的），第二次改用 T-114
      const r = await post('/api/spec/runs', { raw: '匯出報表偶爾失敗，也太慢', project: PROJ, model: m, ticketId: m === 'opus' ? 'T-114' : 'T-113' });
      assert.ok(r.run, JSON.stringify(r));
      await until(async () => { const x = (await get('/api/spec/runs/' + r.run.id)).run; return x && x.status !== 'running' && x; }, 15000, 'spec 停下');
      await post(`/api/spec/runs/${r.run.id}/cancel`);
    }, 8); // T-033 起影響分析改成 4 角度平行掃描再合併，一次需求 → Spec 共 8 次 spawn
  }
  // 10 一次問完（面板版）：有專案（唯讀、cwd＝專案）與沒有專案（不給工具、cwd＝暫存資料夾）
  for (const [name, b] of [['10-grill/project', { topic: '要不要支援匯出 csv', project: PROJ, model: 'default' }], ['10-grill/no-project', { topic: '要不要支援匯出 csv', model: 'sonnet' }]]) {
    await snapCase(name, '', async () => {
      const r = await post('/api/grill/runs', b);
      assert.ok(r.run, JSON.stringify(r));
      await until(async () => { const x = (await get('/api/grill/runs/' + r.run.id)).run; return x && x.status !== 'running' && x; }, 15000, 'grill 停下');
    });
  }

  if (process.env.CC_SNAPSHOT_UPDATE) fs.writeFileSync(SNAP, JSON.stringify(results, null, 2) + '\n');
  const snap = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
  assert.deepEqual(Object.keys(results), Object.keys(snap), '情境清單與基準相同');
  for (const k of Object.keys(snap)) assert.deepEqual(results[k], snap[k], k);
});
