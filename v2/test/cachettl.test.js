// T-025（CC-71）：側欄的快取過期倒數與「已壓縮」標示。
// S1：claude 清單解析（parseSession）多回 apiTs（最後一筆有用量、非側鏈、非合成的 assistant 時間）與 compact（最後一個
//     compact_boundary 在那之後＝壓縮後還沒新回應）；只用檔尾 128KB，找不到時照 promptTs 的退路（沿用 prev 或整檔一次）；清單快取 v7 → v8。
// 全部用拋棄式 CC_HOME／HOME；不碰真的 ~/.claude、CODEX_HOME、GEMINI_CLI_HOME。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-cachettl-'));
const UH = path.join(ROOT, 'home');
fs.mkdirSync(UH, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude'); // 不存在：不會碰到使用者的 claude
after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

const { parseSession, TAIL_BYTES } = await import('../core/agents/claude/jsonl.js');

const dir = path.join(ROOT, 'files'); fs.mkdirSync(dir, { recursive: true });
let n = 0;
const write = (rows) => { const f = path.join(dir, `s${++n}.jsonl`); fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); return f; };
const ts = (min) => new Date(Date.UTC(2026, 11, 9, 0, min, 0)).toISOString();
const user = (t, text, extra = {}) => ({ type: 'user', timestamp: t, message: { role: 'user', content: text }, ...extra });
const asst = (t, input, read = 0, create = 0, extra = {}, model = 'claude-opus-5-5') => ({ type: 'assistant', timestamp: t, message: { role: 'assistant', model, content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: create, output_tokens: 5 } }, ...extra });
const boundary = (t, meta) => ({ type: 'system', subtype: 'compact_boundary', timestamp: t, content: 'Conversation compacted', compactMetadata: meta });
const toolUse = (t, i) => ({ type: 'assistant', timestamp: t, message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'u' + i, name: 'Bash', input: {} }] } });
const toolResult = (t, i, size) => ({ type: 'user', timestamp: t, toolUseResult: {}, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u' + i, content: 'x'.repeat(size) }] } });
const work = (t, k) => Array.from({ length: k }, (_, i) => [toolUse(t, i), toolResult(t, i, 4000)]).flat(); // k×約 4KB 的工具輸出

test('AC1.1 apiTs 取最後一筆有用量的 assistant', async () => {
  const f = write([user(ts(0), 'hi'), asst(ts(1), 100, 2000, 30), user(ts(2), 'again'), asst(ts(3), 10, 2100, 40)]);
  const d = await parseSession(f);
  assert.equal(d.apiTs, ts(3));
  assert.equal(d.compact, null);
});

test('AC1.2 零用量、合成、側鏈的 assistant 不算 API 回應', async () => {
  const f = write([
    user(ts(0), 'hi'), asst(ts(1), 100, 2000, 30),
    asst(ts(2), 0, 0, 0),                                      // 壓縮後保留段重寫的那種：用量全是 0
    asst(ts(3), 50, 0, 0, {}, '<synthetic>'),                  // 合成訊息
    asst(ts(4), 80, 500, 0, { isSidechain: true }),            // 子代理（另一段快取前綴）
  ]);
  const d = await parseSession(f);
  assert.equal(d.apiTs, ts(1));
  assert.equal(d.compact, null);
});

test('AC1.3 壓縮後還沒新回應時有 compact', async () => {
  const rows = (meta) => [user(ts(0), 'hi'), asst(ts(1), 100, 320000, 1008), boundary(ts(5), meta), user(ts(5), 'summary', { isCompactSummary: true }), asst(ts(6), 0, 0, 0)];
  const d = await parseSession(write(rows({ trigger: 'manual', preTokens: 321108, postTokens: 8529 })));
  assert.equal(d.apiTs, ts(1));
  assert.deepEqual(d.compact, { at: ts(5), postTokens: 8529 });
  const old = await parseSession(write(rows({ trigger: 'auto', preTokens: 321108 })));
  assert.deepEqual(old.compact, { at: ts(5), postTokens: null }, '舊版 claude 沒有 postTokens');
});

test('AC1.4 送出下一句後 compact 消失', async () => {
  const f = write([
    user(ts(0), 'hi'), asst(ts(1), 100, 320000, 1008), boundary(ts(5), { trigger: 'manual', postTokens: 8529 }), user(ts(5), 'summary', { isCompactSummary: true }), asst(ts(6), 0, 0, 0),
    user(ts(7), 'next'), asst(ts(8), 10, 0, 9000),
  ]);
  const d = await parseSession(f);
  assert.equal(d.apiTs, ts(8));
  assert.equal(d.compact, null);
});

test('AC1.5 檔尾找不到時沿用上次或整檔找一次', async () => {
  // 檔頭有一筆有用量的 assistant（ts=1），之後 40 組工具輸出（約 160KB）把檔尾 128KB 塞滿
  const f = write([user(ts(0), '長回合'), asst(ts(1), 100, 2000, 30), ...work(ts(2), 40)]);
  const size = fs.statSync(f).size;
  assert.ok(size > TAIL_BYTES, '檔案要大於檔尾範圍');
  const P = ts(30);
  // ① prev：上次解析後只長了 1KB（在檔尾內）→ 沿用 prev（P 是故意給的假值，證明沒整檔讀）
  const kept = await parseSession(f, { bytes: size - 1024, promptTs: ts(0), apiTs: P, compact: null });
  assert.equal(kept.apiTs, P);
  assert.equal(kept.compact, null);
  // ② 不帶 prev → 整檔往回找一次
  const full = await parseSession(f);
  assert.equal(full.apiTs, ts(1));
  assert.equal(full.compact, null);
  // compact 同理：boundary 也被擠出檔尾
  const g = write([user(ts(0), '長回合'), asst(ts(1), 100, 2000, 30), boundary(ts(3), { trigger: 'manual', postTokens: 7000 }), user(ts(3), 'summary', { isCompactSummary: true }), ...work(ts(4), 40)]);
  const gs = fs.statSync(g).size;
  const Q = { at: ts(31), postTokens: 1 };
  const gk = await parseSession(g, { bytes: gs - 1024, promptTs: ts(0), apiTs: P, compact: Q });
  assert.equal(gk.apiTs, P);
  assert.deepEqual(gk.compact, Q);
  const gf = await parseSession(g);
  assert.equal(gf.apiTs, ts(1));
  assert.deepEqual(gf.compact, { at: ts(3), postTokens: 7000 });
  // 檔尾有 boundary、但有用量的 assistant 在檔尾外：compact 取檔尾那筆，apiTs 照退路
  const h = write([user(ts(0), '長回合'), asst(ts(1), 100, 2000, 30), ...work(ts(2), 40), boundary(ts(9), { trigger: 'auto', postTokens: 6000 })]);
  const hs = fs.statSync(h).size;
  const hk = await parseSession(h, { bytes: hs - 1024, promptTs: ts(0), apiTs: P, compact: null });
  assert.equal(hk.apiTs, P);
  assert.deepEqual(hk.compact, { at: ts(9), postTokens: 6000 });
  const hf = await parseSession(h);
  assert.equal(hf.apiTs, ts(1));
  assert.deepEqual(hf.compact, { at: ts(9), postTokens: 6000 });
});

test('AC1.6 清單快取升 v8 並帶新欄位', async () => {
  const agents = await import('../core/agents/index.js');
  const P = await import('../core/paths.js');
  const { parseRollout } = await import('../core/agents/codex/rollout.js');
  const { parseChat } = await import('../core/agents/gemini/chat.js');
  // claude 對話（真的 claude store，拋棄式 CC_HOME）
  const cwd = path.join(ROOT, 'work', 'proj');
  const sid = '25252525-0000-4000-8000-000000000001';
  const cf = path.join(P.PROJECTS_DIR, P.folderOf(cwd), `${sid}.jsonl`);
  fs.mkdirSync(path.dirname(cf), { recursive: true });
  fs.writeFileSync(cf, [user(ts(0), '快取標示', { sessionId: sid, cwd }), asst(ts(1), 100, 2000, 30, { sessionId: sid, cwd })].map((r) => JSON.stringify(r)).join('\n') + '\n');
  // codex、gemini：用各自真的解析器，store 外殼是測試的（不碰 CODEX_HOME／GEMINI_CLI_HOME）
  const xf = path.join(ROOT, 'codex.jsonl');
  const L = (t, type, payload) => JSON.stringify({ timestamp: t, type, payload });
  fs.writeFileSync(xf, [
    L(ts(0), 'session_meta', { id: '25252525-0000-4000-8000-0000000000c1', timestamp: ts(0), cwd, originator: 'codex_cli_rs', cli_version: '0.170.0' }),
    L(ts(1), 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'codex 這邊' }] }),
    L(ts(2), 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '答' }] }),
  ].join('\n') + '\n');
  const gf = path.join(ROOT, 'gemini.jsonl');
  fs.writeFileSync(gf, [
    JSON.stringify({ sessionId: '25252525-0000-4000-8000-0000000000e1', projectHash: 'h', startTime: ts(0), lastUpdated: ts(0), kind: 'main' }),
    JSON.stringify({ id: 'm1', timestamp: ts(1), type: 'user', content: 'gemini 這邊' }),
    JSON.stringify({ id: 'm2', timestamp: ts(2), type: 'gemini', content: '答', model: 'gemini-2.5-pro' }),
  ].join('\n') + '\n');
  const shell = (agent, file, parse) => ({ agent, list: async () => [{ file, state: 'recent' }], parse, sessionIdOf: () => null });
  const stores = [agents.get('claude').store, shell('codex', xf, (f, prev) => parseRollout(f, prev)), shell('gemini', gf, (f, prev) => parseChat(f, { cwd, prev }))];
  // v7 的舊索引：sig 對得上、但資料是假的 → 版號不符要整批重掃
  const st = fs.statSync(cf);
  fs.mkdirSync(path.dirname(P.CACHE_FILE), { recursive: true });
  fs.writeFileSync(P.CACHE_FILE, JSON.stringify({ v: 7, items: { [cf]: { sig: `${st.mtimeMs}:${st.size}`, agent: 'claude', data: { sessionId: sid, title: '舊索引的標題', cwd } } } }));
  const conv = await import('../core/conversations.js');
  const list = await conv.scanAll({ stores, handoff: false, meta: null, bg: null });
  const c = list.find((x) => x.agent === 'claude');
  assert.equal(c.title, '快取標示', 'v7 索引不沿用');
  assert.equal(c.apiTs, ts(1));
  assert.equal(c.compact, null);
  const { colorMark, ...direct } = await parseSession(cf);
  for (const [k, v] of Object.entries(direct)) assert.deepEqual(c[k], v, `claude 欄位 ${k}`);
  for (const agent of ['codex', 'gemini']) {
    const r = list.find((x) => x.agent === agent);
    assert.ok(r, agent);
    assert.equal(r.apiTs, undefined, `${agent} 沒有 apiTs`);
    assert.equal(r.compact, undefined, `${agent} 沒有 compact`);
  }
  const rx = list.find((x) => x.agent === 'codex'), dx = await parseRollout(xf);
  for (const [k, v] of Object.entries(dx)) assert.deepEqual(rx[k], v, `codex 欄位 ${k}`);
  const rg = list.find((x) => x.agent === 'gemini'), dg = await parseChat(gf, { cwd });
  for (const [k, v] of Object.entries(dg)) assert.deepEqual(rg[k], v, `gemini 欄位 ${k}`);
  // 索引延後 5 秒寫回，版號 8、claude 記錄帶新欄位
  let raw = null;
  for (let i = 0; i < 40 && raw?.v !== 8; i++) { await new Promise((r) => setTimeout(r, 250)); try { raw = JSON.parse(fs.readFileSync(P.CACHE_FILE, 'utf8')); } catch { /* 還沒寫 */ } }
  assert.equal(raw?.v, 8);
  assert.equal(raw.items[cf].data.apiTs, ts(1));
  assert.ok('compact' in raw.items[cf].data);
});

// ── S2：判定純函式 v2/web/js/cachettl-map.js（不碰 DOM；CC-72、CC-73 直接接 cacheState）──
const map = () => import('../web/js/cachettl-map.js');
const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const ago = (ms) => new Date(NOW - ms).toISOString();
const MIN = 60000;

test('AC2.1 倒數分鐘與過期邊界', async () => {
  const { cacheState, CACHE_TTL_MS } = await map();
  assert.equal(CACHE_TTL_MS, 3600000);
  const s = cacheState({ agent: 'claude', apiTs: ago(20 * MIN), compact: null }, NOW);
  assert.equal(s.kind, 'live');
  assert.equal(s.minutes, 40);
  assert.equal(s.apiAt, NOW - 20 * MIN);
  assert.equal(s.expiresAt, s.apiAt + 3600000);
  assert.equal(s.remainMs, 40 * MIN);
  assert.equal(s.postTokens, null);
  assert.equal(cacheState({ agent: 'claude', apiTs: ago(59.5 * MIN), compact: null }, NOW).minutes, 1, '剩 30 秒進位成 1 分');
  const e = cacheState({ agent: 'claude', apiTs: ago(60 * MIN), compact: null }, NOW);
  assert.equal(e.kind, 'expired');
  assert.equal(e.remainMs, 0);
});

test('AC2.2 時鐘偏差夾在存活時間內', async () => {
  const { cacheState } = await map();
  const s = cacheState({ agent: 'claude', apiTs: ago(-5 * MIN), compact: null }, NOW);
  assert.equal(s.kind, 'live');
  assert.equal(s.minutes, 60);
  assert.ok(s.remainMs <= 3600000);
});

test('AC2.3 已壓縮優先於過期判定', async () => {
  const { cacheState } = await map();
  const s = cacheState({ agent: 'claude', apiTs: ago(180 * MIN), compact: { at: ago(170 * MIN), postTokens: 8529 } }, NOW);
  assert.equal(s.kind, 'compacted');
  assert.equal(s.postTokens, 8529);
});

test('AC2.4 不適用的情況與舊記錄', async () => {
  const { cacheState } = await map();
  const { LEGACY_AGENT } = await import('../web/js/agents-map.js');
  assert.equal(LEGACY_AGENT, 'claude', '沒有 agent 視為 claude（與 LEGACY_AGENT 同值）');
  assert.equal(cacheState({ agent: 'codex', apiTs: ago(20 * MIN), compact: null }, NOW).kind, 'none');
  assert.equal(cacheState({ agent: 'claude', apiTs: null, compact: null }, NOW).kind, 'none');
  assert.equal(cacheState({ agent: 'claude', apiTs: 'not-a-date', compact: null }, NOW).kind, 'none');
  assert.equal(cacheState({ apiTs: ago(20 * MIN) }, NOW).kind, 'live');
  for (const c of [null, undefined, {}]) assert.equal(cacheState(c, NOW).kind, 'none');
});

test('AC2.5 存活時間可帶參數', async () => {
  const { cacheState } = await map();
  const ttlMs = 5 * MIN;
  assert.equal(cacheState({ agent: 'claude', apiTs: ago(6 * MIN), compact: null }, NOW, { ttlMs }).kind, 'expired');
  const s = cacheState({ agent: 'claude', apiTs: ago(2 * MIN), compact: null }, NOW, { ttlMs });
  assert.equal(s.kind, 'live');
  assert.equal(s.minutes, 3);
});

test('AC2.6 標示文字與估計說明', async () => {
  const { cacheState, cacheLabel } = await map();
  const states = [
    cacheState({ agent: 'claude', apiTs: ago(20 * MIN), compact: null }, NOW),
    cacheState({ agent: 'claude', apiTs: ago(120 * MIN), compact: null }, NOW),
    cacheState({ agent: 'claude', apiTs: ago(30 * MIN), compact: { at: ago(1 * MIN), postTokens: 8529 } }, NOW),
    cacheState({ agent: 'claude', apiTs: ago(30 * MIN), compact: { at: ago(1 * MIN), postTokens: null } }, NOW),
  ];
  const labels = states.map(cacheLabel);
  assert.deepEqual(labels.map((l) => l.text), ['快取剩 40 分', '快取已過期', '已壓縮（8.5k）', '已壓縮']);
  assert.deepEqual(labels.map((l) => l.cls), ['live', 'expired', 'compacted', 'compacted']);
  for (const l of labels) for (const k of ['依最後一次回應推估', '存活 1 小時', '可能只剩 5 分鐘', '推測']) assert.ok(l.tip.includes(k), `${l.text} 的說明含「${k}」：${l.tip}`);
  const hhmm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  assert.ok(labels[0].tip.includes(hhmm(NOW - 20 * MIN)), 'live 附最後一次回應的本地時間');
  assert.ok(labels[1].tip.includes(hhmm(NOW - 120 * MIN)), 'expired 附最後一次回應的本地時間');
  for (const l of labels.slice(2)) assert.ok(l.tip.includes('壓縮後還沒送出下一句；送出後這個標示會消失'), l.tip);
  assert.equal(cacheLabel(cacheState({ agent: 'codex' }, NOW)), null);
});

test('cachettl-map.js 不 import 任何模組、不碰 DOM（首屏小模組，伺服器端可直接 import）', () => {
  const src = fs.readFileSync(new URL('../web/js/cachettl-map.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /^\s*import\s/m);
  assert.doesNotMatch(src, /\b(document|window|localStorage)\b/);
});

// ── S3：側欄標示（畫面以截圖驗，見 docs/specs/T-025_evidence/AC3.1-sidebar.jpg；這裡守接線）──
test('S3 側欄第二行接上 cacheTag：只對未歸檔的列、不另開計時器；樣式取主題變數', () => {
  const src = fs.readFileSync(new URL('../web/js/ui/sidebar.js', import.meta.url), 'utf8');
  assert.match(src, /import \{ cacheState, cacheLabel \} from '\.\.\/cachettl-map\.js';/);
  assert.match(src, /const tag = cacheTag\(c\);[\s\S]*sideMetaParts\(c, tag && tag\.textContent/, '位置由 sideMetaParts 排在時間之後（順序見 sidebar-map.test.js）');
  const fn = src.slice(src.indexOf('function cacheTag('), src.indexOf('function cacheTag(') + 400);
  assert.match(fn, /c\.state !== 'recent'/, '歸檔不顯示');
  assert.match(fn, /h\('span\.cache', \{ class: l\.cls, title: l\.tip \}, l\.text\)/);
  assert.doesNotMatch(fn, /setInterval|setTimeout/);
  const css = fs.readFileSync(new URL('../web/style.css', import.meta.url), 'utf8');
  for (const cls of ['', '.expired', '.compacted']) {
    const at = css.indexOf(`.conv .m .cache${cls} {`);
    assert.ok(at >= 0, `.cache${cls} 有樣式`);
    assert.match(css.slice(at, css.indexOf('}', at)), /color: var\(--/, `.cache${cls} 的顏色取主題變數`);
  }
});
