// T-002 S17（#120，spec R15、R16、D26、D28、附錄 C）：設定 → Agent 頁的純邏輯（web/js/agentpage-map.js）＋頁面結構的靜態守門。
// 畫面本身靠 Electron 自檢截圖（見 docs/AI/agents-page.md）；這裡逐格驗列的狀態、展開規則、指令與版本、背景工作段、ⓘ 的開合。
import * as WS from './web-src.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PAGES, LEGACY_PAGES, resolvePage, parseCards, installedOf, claudeLoginOf, rowsOf, expandOf, showNewConvDefault,
  cmdViewOf, advOpen, upgradeCmds, bgViewOf, BG_NONE_TEXT, tipNext, NOT_INSTALLED_HINT, CLAUDE_TOGGLE_HINT,
} from '../web/js/agentpage-map.js';
import { LAST_AGENT_HINT } from '../web/js/agents-map.js';
import { createDetector } from '../core/agents/detect.js';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const read = (f) => fs.readFileSync(path.join(web, f), 'utf8').replace(/\r\n/g, '\n'); // Windows 簽出是 CRLF：正規式一律對 LF

const CL_SUP = { text: true, web: true, repoWrite: true, claudeSession: true, schema: 'native', readonly: true, stream: true, system: true };
const CX_SUP = { text: true, schema: 'native', readonly: true, stream: true };
const INFO = {
  list: [
    { id: 'claude', label: 'Claude Code', caps: { model: true, effort: true, lifecycle: { archive: true } }, badge: { icon: 'bot', color: '#C06E50', label: 'Claude Code' }, runner: CL_SUP },
    { id: 'codex', label: 'Codex CLI', caps: { model: true, effort: true }, efforts: ['low', 'medium', 'high'], badge: { icon: 'square-terminal', color: '#6C81F1', label: 'Codex CLI' }, runner: CX_SUP, auth: { methods: [{ id: 'account', label: 'Sign in with ChatGPT', short: 'ChatGPT' }, { id: 'key', label: 'API key', short: 'API key' }] } },
    { id: 'gemini', label: 'Gemini CLI', caps: { model: true }, badge: { icon: 'sparkle', color: '#4885CF', label: 'Gemini CLI' }, auth: { methods: [{ id: 'account', label: 'Sign in with Google', short: 'Google' }, { id: 'key', label: 'API key', short: 'API key' }] } },
  ],
  bgJobs: { title: ['text'], aitheme: ['web', 'text'], reorganize: ['repo-write', 'text'], harvest: ['claude-session'] },
};
const se = (on, extra = {}) => ({ agents: Object.fromEntries(['claude', 'codex', 'gemini'].map((id) => [id, { enabled: on.includes(id) }])), ...extra });
const okDet = (bin, version = '0.170.0', extra = {}) => ({ ok: true, required: true, result: { ok: true, reason: 'ok', bin, version, candidates: [{ path: bin, version, ok: true, onPath: true }] }, ...extra });
const missingDet = (required = true) => ({ ok: true, required, result: null, found: [] });
const LOGGED = { ok: true, effective: { loggedIn: true, authMethod: 'claude.ai' } };

test('AC11.1：分類列依序 8 個；舊頁名「模型」「帳號」開 Agent 頁的 Claude 列', () => {
  assert.deepEqual(PAGES, ['一般', '外觀', '終端', 'Agent', '動作', '插件', '遠端存取', '關於']);
  assert.deepEqual(resolvePage('帳號'), { page: 'Agent', agent: 'claude', focus: 'account' });
  assert.deepEqual(resolvePage('模型'), { page: 'Agent', agent: 'claude', focus: 'model' });
  assert.deepEqual(resolvePage('插件'), { page: '插件', agent: null, focus: null });
  assert.equal(resolvePage('不存在').page, '一般');
  assert.equal(resolvePage('constructor').page, '一般', '原型上的名稱不算舊頁名');
  assert.ok(Object.isFrozen(LEGACY_PAGES));
});

test('AC11.1：設定頁原始碼——PAGES 來自 agentpage-map、一般頁沒有 /clear 自動歸檔與 Context 視窗、沒有舊的模型／帳號頁函式', () => {
  const s = read('js/ui/settings.js');
  assert.match(s, /import \{[^}]*\bPAGES\b[^}]*\} from '\.\.\/agentpage-map\.js'/);
  assert.ok(!/const PAGES = /.test(s), 'PAGES 只定義在 agentpage-map.js');
  const general = s.slice(s.indexOf('function general('), s.indexOf('const SWATCH_KEYS'));
  assert.ok(general.length > 100);
  assert.ok(!general.includes('archiveAfterClear') && !general.includes('contextWindow'), '一般頁不再有這兩列');
  assert.ok(!/function (models|account|drawAccount|agentBlock)\(/.test(s), '舊的模型頁、帳號頁、agentBlock 已併進 Agent 頁');
  assert.ok(!/'帳號'|'模型'/.test(read('js/app.js')), 'app.js 不再直接跳舊頁名');
  // 設定鍵不改名（R15）：同樣的 patch 形狀在 Agent 頁
  const p = read('js/ui/agentpage.js');
  for (const k of ['archiveAfterClear: v', 'contextWindow: Number(v)', '{ agents: { [id]: { model: v } } }', '{ agents: { [id]: { effort: v } } }', '{ agents: { claude: { toolModel: v } } }', 'defaultAgent: v', 'backgroundAgent: v'])
    assert.ok(p.includes(k), `Agent 頁的存檔 patch：${k}`);
});

test('parseCards：只收 <id> 與 <id>:adv 的布林值；壞資料回空物件', () => {
  assert.deepEqual(parseCards('{"claude":true,"codex:adv":false,"x":1,"Bad Key":true,"gemini:other":true}'), { claude: true, 'codex:adv': false });
  for (const raw of [null, '', 'not json', '[]', '1', 'null']) assert.deepEqual(parseCards(raw), {});
});

test('installedOf／claudeLoginOf', () => {
  assert.equal(installedOf(null), null);
  assert.equal(installedOf({ ok: false }), null);
  assert.equal(installedOf(okDet('/x/codex')), true);
  assert.equal(installedOf({ ok: true, result: { reason: 'missing' } }), false);
  assert.equal(installedOf({ ok: true, result: null, found: ['/x/gemini'] }), true);
  assert.equal(installedOf(missingDet()), false);
  assert.equal(installedOf({ ok: true, required: false }), null, '不需要偵測的 agent：不知道');
  assert.equal(claudeLoginOf(null).text, '檢查中…');
  assert.deepEqual(claudeLoginOf(LOGGED), { text: '已登入（/login）', cls: 'ok', login: false, needs: false });
  assert.equal(claudeLoginOf({ ok: true, effective: { loggedIn: true, authMethod: 'oauth_token' } }).text, '已登入（OAuth token）');
  assert.equal(claudeLoginOf({ ok: true, effective: { loggedIn: true, authMethod: 'api_key' } }).text, '使用 API key');
  assert.deepEqual(claudeLoginOf({ ok: true, effective: { loggedIn: false } }), { text: '未登入', cls: 'warn', login: true, needs: true });
  assert.equal(claudeLoginOf({ ok: false, error: 'x' }).text, '不確定');
});

test('AC11.2：只啟用 claude 的舊使用者——三列、Claude 一律展開、另兩列依安裝狀態（沒裝的開關停用）、沒有「新對話預設」', () => {
  const s = se(['claude']);
  const rows = rowsOf(INFO, s, { claude: { detect: { ok: true, required: false, result: null, found: ['/usr/local/bin/claude'] }, account: LOGGED }, codex: { detect: { ok: true, required: true, result: null, found: ['/x/codex'] } }, gemini: { detect: missingDet() } });
  assert.deepEqual(rows.map((r) => r.id), ['claude', 'codex', 'gemini']);
  const [cl, cx, ge] = rows;
  assert.deepEqual([cl.enabled, cl.status.text, cl.toggle], [true, '已登入（/login）', { disabled: true, hint: LAST_AGENT_HINT }], '最後一個啟用的開關停用＋ⓘ');
  assert.deepEqual([cx.kind, cx.status.text, cx.toggle.disabled, cx.expandable], ['off', '', false, false], '已安裝、沒啟用：列上空白、開關可開、不可展開');
  assert.deepEqual([ge.kind, ge.status.text, ge.toggle, ge.expandable], ['missing', '未安裝', { disabled: true, hint: NOT_INSTALLED_HINT }, true], '沒裝：開關停用、仍可展開');
  const ex = expandOf(rows, { claude: false, gemini: false });
  assert.deepEqual(ex.claude, { open: true, forced: true }, '只啟用一個：一律展開（手動收合的紀錄不算）');
  assert.equal(ex.codex.open, false); assert.equal(ex.gemini.open, false);
  assert.equal(showNewConvDefault(INFO, s), false);
  assert.deepEqual(rows.map((r) => r.badge.icon), ['bot', 'square-terminal', 'sparkle'], '列上一律畫徽章（不看 badgeFor 的單一 agent 規則）');
});

test('AC11.3：claude、codex 啟用、codex 未登入、gemini 未安裝 → 需要處理的展開、正常的收合；出現「新對話預設」', () => {
  const s = se(['claude', 'codex']);
  // codex 的登入狀態（#122）：帳號還沒查回來＝「檢查中…」；已登入＝收合；未登入＝需要處理、展開
  const CX_IN = { ok: true, login: { loggedIn: true, via: 'chatgpt' }, auth: { env: [] } }, CX_OUT = { ok: true, login: { loggedIn: false, via: null }, auth: { env: [] } };
  const status = { claude: { detect: { ok: true, required: false, result: null, found: ['/c'] }, account: LOGGED }, codex: { detect: okDet('/x/codex') }, gemini: { detect: missingDet() } };
  const r0 = rowsOf(INFO, s, status);
  assert.deepEqual([r0[1].kind, r0[1].status.text, r0[1].needs], ['login', '檢查中…', false], 'codex 的帳號還沒查回來');
  const rows = rowsOf(INFO, s, { ...status, codex: { ...status.codex, account: CX_IN } });
  assert.equal(rows[0].status.text, '已登入（/login）');
  assert.deepEqual([rows[1].kind, rows[1].status, rows[1].needs], ['login', { text: '已登入（ChatGPT）', cls: 'ok', login: false }, false]);
  const rOut = rowsOf(INFO, s, { ...status, codex: { ...status.codex, account: CX_OUT } });
  assert.deepEqual([rOut[1].status, rOut[1].needs], [{ text: '未登入', cls: 'warn', login: true }, true], '列上「未登入 · 按這裡登入」（AC12.7）');
  assert.equal(expandOf(rOut, {}).codex.open, true, 'codex 未登入＝需要處理、展開');
  const ex = expandOf(rows, {});
  assert.deepEqual([ex.claude.open, ex.codex.open, ex.gemini.open], [false, false, false], '都正常＝全部收合（沒裝但沒啟用的不算需要處理）');
  const needCodex = rows.map((r) => (r.id === 'codex' ? { ...r, needs: true } : r));
  assert.deepEqual(Object.values(expandOf(needCodex, {})).map((x) => x.open), [false, true, false], '需要處理的那一列展開');
  assert.deepEqual(Object.values(expandOf(needCodex, { codex: false, claude: true })).map((x) => x.open), [true, false, false], '手動狀態（cc2.agentCards）優先');
  assert.equal(showNewConvDefault(INFO, s), true);
  // Claude 未登入：列上「未登入」＋登入連結、需要處理
  const r2 = rowsOf(INFO, s, { ...status, claude: { ...status.claude, account: { ok: true, effective: { loggedIn: false } } } });
  assert.deepEqual([r2[0].status, r2[0].needs], [{ text: '未登入', cls: 'warn', login: true }, true]);
  assert.equal(expandOf(r2, {}).claude.open, true);
});

test('rowsOf：啟用中的版本太舊／無法執行／沒裝／檢查中；零啟用時沒裝的全部展開', () => {
  const s = se(['claude', 'codex', 'gemini']);
  const old = { ok: true, required: true, result: { ok: false, reason: 'old', bin: '/x/codex', version: '0.1.0', candidates: [] } };
  const broken = { ok: true, required: true, result: { ok: false, reason: 'broken', bin: '/x/gemini', version: null, candidates: [] } };
  let rows = rowsOf(INFO, s, { codex: { detect: old }, gemini: { detect: broken } });
  assert.deepEqual(rows.map((r) => [r.kind, r.status.text, r.needs]), [['login', '檢查中…', false], ['old', '版本太舊', true], ['broken', '無法執行', true]]);
  rows = rowsOf(INFO, s, { codex: { detect: missingDet(), checking: true }, gemini: { detect: { ok: true, required: true, result: { ok: false, reason: 'missing', candidates: [] } } } });
  assert.deepEqual(rows.slice(1).map((r) => [r.kind, r.status.text, r.needs]), [['checking', '檢查中…', false], ['missing', '未安裝', true]]);
  assert.equal(rowsOf(INFO, s, {})[1].status.text, '檢查中…', '啟用中、偵測結果還沒回');
  // 零啟用（全新安裝一個都沒找到）
  const z = se([]), zr = rowsOf(INFO, z, { claude: { detect: { ok: true, required: false, result: null, found: [] } }, codex: { detect: missingDet() }, gemini: { detect: missingDet() } });
  assert.ok(zr.every((r) => r.kind === 'missing' && r.toggle.disabled && r.expandable));
  assert.deepEqual(Object.values(expandOf(zr, {})).map((x) => x.open), [true, true, true]);
  assert.deepEqual(Object.values(expandOf(zr, { codex: false })).map((x) => x.open), [true, false, true]);
  // focus（舊頁名）：強制展開那一列
  assert.equal(expandOf(rowsOf(INFO, se(['claude', 'codex']), {}), { claude: false }, 'claude').claude.open, true);
});

test('AC11.4：沒裝的「安裝好了，重新檢查」找到後開關變可用、不自動啟用；只剩一個啟用時它的開關停用', () => {
  const s = se(['claude']);
  const before = rowsOf(INFO, s, { gemini: { detect: missingDet() } })[2];
  const after = rowsOf(INFO, s, { gemini: { detect: okDet('/x/gemini', '0.68.0') } })[2];
  assert.equal(before.toggle.disabled, true);
  assert.deepEqual([after.toggle.disabled, after.enabled, after.kind], [false, false, 'off']);
  assert.equal(rowsOf(INFO, se(['codex']), {})[1].toggle.disabled, true, '只開 codex 的人也不能關 codex');
  assert.equal(rowsOf(INFO, se(['claude', 'codex']), {})[0].toggle.disabled, false);
  assert.equal(rowsOf(INFO, se(['claude', 'codex']), {})[0].toggle.hint, CLAUDE_TOGGLE_HINT, 'Claude 開關可以按時，舊的說明收進 info 提示');
});

test('AC12.1：codex 偵測正常（PATH 上一支）→ 沒有路徑輸入框要展開，「進階」只有「Codex CLI 0.x（/路徑）」', () => {
  const v = cmdViewOf('Codex CLI', okDet('/usr/local/bin/codex', '0.170.0'), {});
  assert.equal(v.line, 'Codex CLI 0.170.0（/usr/local/bin/codex）');
  assert.deepEqual([v.problem, v.picker, v.customBin], [null, null, { value: '', open: false }]);
  assert.equal(advOpen({}, 'codex', v), false, '「進階」預設收合');
  assert.equal(cmdViewOf('Claude Code', { ok: true, required: false, result: null, found: ['/c/claude'] }).customBin, null, 'claude 沒有指令路徑設定');
});

test('AC12.2：版本太舊／PATH 上兩支一支合格（選單只列偵測到的路徑與版本）／沒裝', () => {
  const old = { ok: true, required: true, result: { ok: false, reason: 'old', bin: '/a/codex', version: '0.1.0', candidates: [{ path: '/a/codex', version: '0.1.0', ok: false, onPath: true }] } };
  const v = cmdViewOf('Codex CLI', old, {});
  assert.deepEqual([v.problem, v.version, v.picker], ['old', '0.1.0', null]);
  assert.deepEqual(upgradeCmds('codex', 'darwin'), ['npm install -g @openai/codex@latest', 'brew upgrade --cask codex']);
  assert.deepEqual(upgradeCmds('codex', 'win32'), ['npm install -g @openai/codex@latest']);
  assert.deepEqual(upgradeCmds('gemini', 'linux'), ['npm install -g @google/gemini-cli@latest']);
  assert.deepEqual(upgradeCmds('gemini', 'darwin'), ['npm install -g @google/gemini-cli@latest', 'brew upgrade gemini-cli']);
  assert.deepEqual(upgradeCmds('nope', 'darwin'), []);
  const two = { ok: true, required: true, result: { ok: false, reason: 'old', bin: '/a/codex', version: '0.1.0', candidates: [{ path: '/a/codex', version: '0.1.0', ok: false, onPath: true }, { path: '/b/codex', version: '0.170.0', ok: true, onPath: true }] } };
  const p = cmdViewOf('Codex CLI', two, {});
  assert.deepEqual(p.picker, { options: [{ path: '/a/codex', version: '0.1.0', ok: false, current: true }, { path: '/b/codex', version: '0.170.0', ok: true, current: false }], urgent: true });
  assert.equal(p.customBin.open, false, '三種情況都沒有自由輸入框要展開');
  // 兩支都合格：選單收在「進階」
  const both = { ok: true, required: true, result: { ...two.result, ok: true, reason: 'ok', version: '0.170.0', bin: '/b/codex', candidates: two.result.candidates.map((c) => ({ ...c, ok: true })) } };
  assert.equal(cmdViewOf('Codex CLI', both, {}).picker.urgent, false);
  assert.equal(cmdViewOf('Codex CLI', missingDet(), {}).line, 'Codex CLI：還沒檢查');
  assert.equal(cmdViewOf('Codex CLI', { ok: true, required: true, result: { ok: false, reason: 'missing', bin: null, candidates: [] } }, {}).problem, 'missing');
});

test('AC12.3：既有的自訂路徑（不在 PATH 候選裡）照用、值不清；「進階」展開一次並顯示原值；手動收合後不再自己打開', () => {
  const d = { ok: true, required: true, result: { ok: true, reason: 'ok', source: 'setting', bin: '/opt/x/codex', version: '0.170.0', candidates: [{ path: '/opt/x/codex', version: '0.170.0', ok: true, onPath: false }, { path: '/usr/bin/codex', version: '0.170.0', ok: true, onPath: true }] } };
  const v = cmdViewOf('Codex CLI', d, { bin: '/opt/x/codex' });
  assert.deepEqual(v.customBin, { value: '/opt/x/codex', open: true });
  assert.equal(advOpen({}, 'codex', v), true);
  assert.equal(advOpen({ 'codex:adv': false }, 'codex', v), false);
  assert.equal(cmdViewOf('Codex CLI', { ok: true, required: true, result: null, found: [] }, { bin: '/opt/x/codex' }).customBin.open, false, '偵測還沒回：不判斷（不先閃一下展開）');
  const pg = read('js/ui/agentpage.js');
  assert.match(pg, /writeCard\(`\$\{id\}:adv`, false\)/, '自動展開一次後記下收合，下次開 App 不再自己打開');
  assert.ok(!/writeCard\(id, true\)/.test(pg), '打開開關不算手動展開，不寫 cc2.agentCards');
  // 設定的路徑就在 PATH 上（從選單選的）：顯示「已選這一支」，不必展開
  const onPath = cmdViewOf('Codex CLI', { ...d, result: { ...d.result, bin: '/usr/bin/codex' } }, { bin: '/usr/bin/codex' });
  assert.equal(onPath.customBin.open, false);
  assert.equal(onPath.picker.options.find((o) => o.current).path, '/usr/bin/codex');
});

test('AC12.3（偵測端）：candidates 標出 onPath——設定的路徑不在 PATH 上是 false、PATH 上的是 true', async () => {
  const det = createDetector({
    exec: async (bin, args) => (args[0] === '--version' ? 'codex-cli 0.170.0' : ''),
    which: async () => ['/usr/bin/codex'], exists: () => true, real: (p) => p, env: {}, platform: 'linux',
  });
  const r = await det.check({ id: 'codex', label: 'Codex CLI', requires: { cmd: 'codex', env: 'CC_CODEX_BIN', minVersion: '0.1.0' } }, { settingBin: '/opt/x/codex' });
  assert.equal(r.bin, '/opt/x/codex');
  assert.deepEqual(r.candidates.map((c) => [c.path, c.onPath]), [['/opt/x/codex', false], ['/usr/bin/codex', true]]);
});

test('AC11.6：背景工作——啟用 claude 與 codex 時「執行」下拉只有這兩個；選 codex 後模型是自由輸入、列出改由 Claude Code 執行的工作；只啟用一個時沒有下拉', () => {
  const two = bgViewOf(INFO, se(['claude', 'codex']));
  assert.deepEqual([two.options, two.select, two.cur, two.model], [[['claude', 'Claude Code'], ['codex', 'Codex CLI']], true, 'claude', 'list']);
  assert.deepEqual(two.gaps, [], 'claude 做得到全部');
  const cx = bgViewOf(INFO, se(['claude', 'codex'], { backgroundAgent: 'codex' }));
  assert.deepEqual([cx.cur, cx.model], ['codex', 'free']);
  assert.deepEqual(cx.gaps, ['AI 配色、整理 commit：改由 Claude Code 執行'], '萃取知識本來就只屬於 claude 對話，不列');
  const one = bgViewOf(INFO, se(['claude']));
  assert.deepEqual([one.select, one.text, one.model], [false, '由 Claude Code 執行', 'list']);
  const onlyCx = bgViewOf(INFO, se(['codex']));
  assert.deepEqual([onlyCx.select, onlyCx.text, onlyCx.model], [false, '由 Codex CLI 執行', 'free']);
  assert.deepEqual(onlyCx.gaps, ['AI 配色、整理 commit、萃取知識：沒有已啟用的 agent 做得到，不提供']);
  const none = bgViewOf(INFO, se(['gemini']));
  assert.deepEqual([none.options, none.text, none.model, none.gaps], [[], BG_NONE_TEXT, null, []], 'gemini 在這份假資料裡沒有 runner');
});

test('AC11.8：ⓘ 的開合——hover／focus 顯示、離開收；點一下釘住、再點一下收；點別處、Esc 收；同時最多一個', () => {
  let s = null;
  s = tipNext(s, { type: 'enter', id: 'a' }); assert.deepEqual(s, { id: 'a', pinned: false }, '滑鼠移入');
  s = tipNext(s, { type: 'leave', id: 'a' }); assert.equal(s, null, '移出');
  s = tipNext(s, { type: 'focus', id: 'a' }); assert.equal(s.id, 'a', '鍵盤 Tab 到它');
  s = tipNext(s, { type: 'focus', id: 'b' }); assert.deepEqual(s, { id: 'b', pinned: false }, '同時最多一個');
  s = tipNext(s, { type: 'blur', id: 'a' }); assert.equal(s.id, 'b', '別顆的 blur 不影響');
  s = tipNext(s, { type: 'esc' }); assert.equal(s, null, 'Esc');
  // 觸控：點一下（瀏覽器可能先給 focus）→ 顯示；再點一下 → 收起
  s = tipNext(s, { type: 'focus', id: 'c' }); s = tipNext(s, { type: 'tap', id: 'c' }); assert.deepEqual(s, { id: 'c', pinned: true });
  s = tipNext(s, { type: 'blur', id: 'c' }); assert.deepEqual(s, { id: 'c', pinned: true }, '釘住的不因 blur 收');
  s = tipNext(s, { type: 'tap', id: 'c' }); assert.equal(s, null, '再點一下');
  s = tipNext(s, { type: 'tap', id: 'c' }); s = tipNext(s, { type: 'tap', id: 'd' }); assert.deepEqual(s, { id: 'd', pinned: true }, '點另一顆換過去');
  s = tipNext(s, { type: 'outside' }); assert.equal(s, null, '點別處');
  assert.equal(tipNext(undefined, { type: 'leave', id: 'x' }), null);
});

test('AC11.8：ⓘ 的實作——aria-describedby 連到提示、Esc 在 window capture 先吃（不關掉整個設定）、觸控不送 hover', () => {
  const t = read('js/ui/infotip.js');
  assert.match(t, /'aria-describedby': id/);
  assert.match(t, /role: 'tooltip'/);
  assert.match(t, /window\.addEventListener\('keydown', \(e\) => \{\n    if \(e\.key !== 'Escape' \|\| !state\) return;[\s\S]*?stopImmediatePropagation\(\);\n  \}, true\);/, 'Esc 掛在 window capture（早於 layer.js 在 document capture 的那個）');
  assert.match(t, /if \(e\.pointerType === 'mouse'\) send\(\{ type: 'enter'/, '觸控不送 hover');
  assert.match(t, /icon\('info'\)/, '圖示用 sprite 的 Lucide info');
  // 頁上沒有常駐說明行：Agent 頁與帳號區不用 .d 說明格（舊的 row(k, v, d) 第三個參數），一律 ⓘ
  for (const f of ['js/ui/agentpage.js', 'js/ui/agentaccount.js']) assert.ok(!/h\('div\.d'/.test(read(f)), `${f} 沒有常駐說明行`);
});

test('AC8.3 前端 Claude 端點表改指新路徑', () => {
  const acc = read('js/ui/agentaccount.js');
  const m = acc.match(/const CLAUDE_EP = Object\.freeze\(\{([^}]*)\}\)/);
  assert.ok(m, '找得到 CLAUDE_EP');
  const lits = m[1].match(/'[^']*'/g) || [];
  assert.equal(lits.length, 9, 'CLAUDE_EP 剛好 9 個字面字串');
  const want = ['', '/token', '/key', '/cred-remove', '/test', '/open', '/logout', '/import', '/env-delete'].map((s) => `'/api/agents/claude/account${s}'`);
  assert.deepEqual([...lits].sort(), want.sort());
  assert.ok(!acc.includes('/api/account'), '檔內不再出現舊路徑 /api/account');
  assert.ok(!acc.includes("api.post('/api/"), '端點不寫死在呼叫處');
});

test('AC11.5：Agent 頁每一列的請求以那一列的 agent 為準（帳號區帶 x-cc-agent: <那一列>；端點只在 endpointsOf 一處，#122）', () => {
  const acc = read('js/ui/agentaccount.js');
  assert.match(acc, /slowGet\(endpointsOf\(id\)\.status, \{ fresh, agent: id \}\)/);
  // T-036 S9（R8）：Claude 的端點改指 /api/agents/claude/account*（刻意推翻 AC11.5「Claude 端點與改動前相同」）；codex／gemini 走 /api/agents/<id>/account
  for (const p of ["status: '/api/agents/claude/account'", "token: '/api/agents/claude/account/token'", "key: '/api/agents/claude/account/key'", "test: '/api/agents/claude/account/test'", "login: '/api/agents/claude/account/open'", "remove: '/api/agents/claude/account/cred-remove'", "logout: '/api/agents/claude/account/logout'", "import: '/api/agents/claude/account/import'", "envDelete: '/api/agents/claude/account/env-delete'"]) assert.ok(acc.includes(p), p);
  assert.match(acc, /const b = `\/api\/agents\/\$\{encodeURIComponent\(id\)\}\/account`/);
  assert.match(acc, /const AG = \(id\) => \(\{ agent: id \}\);/);
  assert.ok(!acc.includes("api.post('/api/"), '端點不寫死在呼叫處');
  const posts = acc.split('\n').filter((l) => l.includes('api.post('));
  assert.ok(posts.length >= 8);
  for (const l of posts) assert.match(l, /api\.post\([^;]*endpointsOf\(id\)[^;]*, AG\(id\)\)/, `每個 POST 都經 endpointsOf 並帶那一列的 agent：${l.trim().slice(0, 120)}`);
  const page = read('js/ui/agentpage.js');
  assert.match(page, /\/api\/agents\/detect\?id=/);
});

test('AC11.7：手機版面規則只在尾端區塊——列全寬、開關與 ⓘ 的可點範圍 ≥ 44px', () => {
  const css = WS.css().replace(/\r\n/g, '\n');
  const BREAK = '(max-width: 768px), (pointer: coarse) and (max-height: 500px)';
  const at = css.indexOf(`@media ${BREAK} {`);
  const block = css.slice(at), desk = css.slice(0, at);
  assert.match(block, /\n  \.ag-head \{[^}]*min-height: 44px;/);
  assert.match(block, /\n  \.ag-sw::before \{[^}]*inset: -11px/);
  assert.match(block, /\n  \.info::before \{[^}]*inset: -11px/);
  assert.match(block, /\n  input\.ag-sw\[type="checkbox"\] \{[^}]*width: 40px;[^}]*height: 22px;/, '手機區塊的 checkbox 24px 規則不能壓扁開關');
  assert.ok(!desk.includes('.ag-head { min-height: 44px'), '桌面規則不帶手機的尺寸');
});

test('AC12.8：codex、gemini 從沒設過模型＝argv 不帶 -m／-c model_reasoning_effort；新對話框與 Agent 頁顯示「CLI 預設」', async () => {
  process.env.CC_HOME ||= fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'cc-v2-agentpage-'));
  const { normalizeSettings } = await import('../core/settings.js');
  const agents = await import('../core/agents/index.js');
  const s = normalizeSettings({ agents: { codex: { enabled: true }, gemini: { enabled: true } } });
  // 伺服器的 resolveStart 把 'default' 換成 null 再交給 launch（server/wshub.js 的 pick）；這裡守住那一行，再用同一條規則呼叫 adapter
  const srv = fs.readFileSync(path.join(web, '..', 'server', 'wshub.js'), 'utf8');
  assert.match(srv, /const pick = \(v\) => \(v && v !== 'default' \? v : null\);/);
  assert.match(srv, /model: pick\(m\.model \|\| pref\.model\), effort: pick\(m\.effort \|\| pref\.effort\)/);
  const pick = (v) => (v && v !== 'default' ? v : null);
  for (const id of ['codex', 'gemini']) {
    const model = pick(s.agents[id].model), effort = pick(s.agents[id].effort);
    assert.deepEqual([s.agents[id].model, s.agents[id].effort], ['default', 'default'], `${id} 的預設＝CLI 預設`);
    const args = agents.get(id).launch({ mode: 'new', bin: `/opt/fake/${id}`, sessionId: '00000000-0000-4000-8000-000000000000', model, effort }).args;
    assert.ok(!args.includes('-m') && !args.some((a) => String(a).startsWith('model_reasoning_effort')), `${id}：${args.join(' ')}`);
  }
  // 兩個畫面的模型下拉都經 modelOptions（#130）：第一項一律是 'default'（CLI 預設），沒清單來源（gemini）或清單還沒到＝只有它
  assert.match(read('js/ui/newconv.js'), /modelOptions\(ag, S\)/, '新對話框的模型下拉經 modelOptions');
  assert.match(read('js/ui/agentpage.js'), /const modelSel = \(id\) => \{ const s = sel\(modelOptions\(id, S\)/, 'Agent 頁的對話模型下拉經 modelOptions');
  assert.match(read('js/ui/agentpage.js'), /irow\('對話模型', modelSel\(id\),/);
  const { modelOptions } = await import('../web/js/agents-map.js');
  assert.deepEqual(modelOptions('gemini', { models: [{ value: 'opus', name: 'Opus' }], agentModels: {} }), [{ value: 'default', name: 'CLI 預設' }], 'gemini 只有「CLI 預設」');
  assert.equal(modelOptions('codex', { agentModels: { codex: [{ value: 'gpt-x', name: 'GPT-X' }] } })[0].value, 'default', 'codex 有清單時「CLI 預設」仍在最前（沒設過＝選它）');
});

test('codex 即時狀態開關（codexLive）：預設關、只有明確 true 才開；Agent 頁 codex 那張卡片有開關，說明講清楚 originator 副作用', async () => {
  const { normalizeSettings } = await import('../core/settings.js');
  assert.equal(normalizeSettings({}).codexLive, false, '預設關');
  for (const v of ['true', 1, 'yes', null]) assert.equal(normalizeSettings({ codexLive: v }).codexLive, false, `codexLive=${JSON.stringify(v)} 不算開`);
  assert.equal(normalizeSettings({ codexLive: true }).codexLive, true);
  const p = read('js/ui/agentpage.js');
  assert.match(p, /const live = chk\(S\.settings\.codexLive === true, \(v\) => save\(\{ codexLive: v \}\)\); live\.disabled = isRemote\(\);/, 'codex 卡片有開關；遠端裝置上停用（伺服器也 403，remote.test.js）');
  assert.match(p, /irow\('即時狀態', live, isRemote\(\) \? `只能在這台電腦上開關。\$\{CODEX_LIVE_HINT\}` : CODEX_LIVE_HINT\)/, '遠端時說明為什麼不能切');
  const hint = /const CODEX_LIVE_HINT = '([^']+)'/.exec(p)?.[1] || '';
  assert.match(hint, /副作用/); assert.match(hint, /originator/); assert.match(hint, /overworkbench/);
  const { get } = await import('../core/agents/index.js');
  assert.equal(get('codex').live.setting, 'codexLive', '伺服器只經 adapter 的 live.setting 認得這個開關（不在 server 寫死 codex）');
  assert.equal(get('claude').live.setting, undefined, 'claude 的即時狀態沒有開關');
});
