// T-002 #77：TuiProfile（claude 的值）與前端的純函式 resolveAction／injectPlan／sendNowPlan／nextDraft（web/js/tui-map.js）。
// AC3.1：claude 分頁送進 PTY 的位元組與間隔＝改動前寫死在 tabs.js 的值（端到端的位元組另由 tui-bytes.mjs 比對 Electron 自檢錄下的）。
// AC3.3：TuiProfile 沒有某個 canonical 指令時，動作被濾掉（測試專用 profile）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-tui-'));
const UH = path.join(ROOT, 'home');
fs.mkdirSync(UH, { recursive: true });
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.HOME = UH; process.env.USERPROFILE = UH; // TermManager 開的 claude 會掛 statusline relay，relay 會讀 ~/.claude/settings.json
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude');
process.env.CODEX_HOME = path.join(ROOT, 'codex-home'); // codex 分頁的追行會拍 rollout 快照：只讀拋棄式 CODEX_HOME（#84）
fs.mkdirSync(process.env.CODEX_HOME, { recursive: true });
const agents = await import('../core/agents/index.js');
const { TUI } = await import('../core/agents/claude/tui.js');
const { BUILTIN_ACTIONS } = await import('../core/actions.js');
const { TermManager, termInfo } = await import('../core/pty.js');
const M = await import('../web/js/tui-map.js');
const { softKeySeq } = await import('../web/js/softkeys-map.js');
after(() => { fs.rmSync(ROOT, { recursive: true, force: true }); });

const claude = agents.get('claude');
// 像 gemini 的測試專用 profile：沒有暫存、沒有 sendNow、沒有 compact；單行也包 bracketed paste（像 codex）
const BARE = { keys: { newline: '\x1b\r', cycleMode: '\x1b[Z', interrupt: '\x1b' }, paste: { wrapInject: true, imagePath: true }, newSessionCommands: [{ cmd: '/clear', args: true }], commands: { clear: '/clear', compress: '/compress', model: '/model' } };

test('claude TuiProfile：值＝改動前 tabs.js／actions.js 寫死的序列，整份凍結、掛在 adapter 上', () => {
  assert.equal(claude.tui, TUI);
  assert.deepEqual(TUI, {
    keys: { stash: '\x13', sendNow: ['\x18', '\x13'], newline: '\x1b\r', cycleMode: '\x1b[Z', interrupt: '\x1b', killLineStart: '\x15' },
    input: { box: 'rules' },
    paste: { wrapInject: false, imagePath: true },
    newSessionCommands: [{ cmd: '/clear', args: false }],
    commands: { compact: '/compact', clear: '/clear', context: '/context', model: '/model', rename: '/rename', effort: '/effort', advisor: '/advisor', color: '/color' },
  });
  const frozen = (o) => Object.isFrozen(o) && Object.values(o).every((v) => !v || typeof v !== 'object' || frozen(v));
  assert.ok(frozen(TUI));
  assert.deepEqual(JSON.parse(JSON.stringify(TUI)), TUI, '可序列化（隨 termInfo 送前端）');
});

test('AC3.1 內建動作 canonical 化：用 claude 的 profile 解析出來＝改動前的 text／key', () => {
  const before = { // 改動前 core/actions.js 的值
    'b-mode': { key: '\x1b[Z' }, 'b-compact': { text: '/compact', submit: true }, 'b-clear': { text: '/clear', submit: true },
    'b-context': { text: '/context', submit: true }, 'b-model': { text: '/model', submit: true }, 'b-rename': { text: '/rename', submit: true },
    'b-effort': { text: '/effort', submit: true }, 'b-advisor': { text: '/advisor', submit: true }, 'b-review': { text: '/code-review', submit: true },
    'b-wrap': { text: '收尾', submit: true },
  };
  for (const [id, want] of Object.entries(before)) assert.deepEqual(M.resolveAction(BUILTIN_ACTIONS.find((a) => a.id === id), TUI), want, id);
  assert.equal(BUILTIN_ACTIONS.find((a) => a.id === 'b-compact').text, undefined, '內建「對話」動作不再寫死 slash 文字');
  assert.deepEqual(M.actionsFor(BUILTIN_ACTIONS, TUI).map((a) => a.id), BUILTIN_ACTIONS.map((a) => a.id), 'claude 全部看得到、順序不變');
  const shown = M.actionsFor(BUILTIN_ACTIONS, TUI).find((a) => a.id === 'b-compact');
  assert.equal(shown.text, '/compact', '顯示用的清單補上 text（動作列提示、命令面板的搜尋與「(/compact)」）');
  assert.equal(shown.cmd, 'compact');
  // 使用者自訂與 Skills 照 text；submit=false 保留
  assert.deepEqual(M.resolveAction({ text: '請修正 <票號>', submit: false }, TUI), { text: '請修正 <票號>', submit: false });
  assert.deepEqual(M.resolveAction({ text: '/my-skill', skill: true, submit: true }, BARE), { text: '/my-skill', submit: true });
  assert.equal(M.resolveAction(null, TUI), null);
});

test('AC3.1 injectPlan（claude）：暫存 60ms → 本文 → 30／120ms → Enter；只填入不暫存、不補 Enter', () => {
  const p = (text, o) => M.injectPlan(text, TUI, o);
  assert.deepEqual(p('/compact', {}), [{ d: '\x13', wait: 0 }, { d: '/compact', wait: 60 }, { d: '\r', wait: 30 }], '不知道有沒有草稿＝當作有');
  assert.deepEqual(p('/compact', { draft: true }), [{ d: '\x13', wait: 0 }, { d: '/compact', wait: 60 }, { d: '\r', wait: 30 }]);
  assert.deepEqual(p('/compact', { draft: false }), [{ d: '/compact', wait: 0 }, { d: '\r', wait: 30 }]);
  assert.deepEqual(p('a\nb', {}), [{ d: '\x13', wait: 0 }, { d: '\x1b[200~a\nb\x1b[201~', wait: 60 }, { d: '\r', wait: 120 }], '多行包 bracketed paste、Enter 等 120ms');
  assert.deepEqual(p('a\nb', { draft: false }), [{ d: '\x1b[200~a\nb\x1b[201~', wait: 0 }, { d: '\r', wait: 120 }]);
  assert.deepEqual(p('只填入', { submit: false, draft: true }), [{ d: '只填入', wait: 0 }]);
  assert.deepEqual(p('x\ny', { submit: false }), [{ d: '\x1b[200~x\ny\x1b[201~', wait: 0 }]);
});

test('inject 只在 tui.keys.stash 存在時送暫存鍵；tui.paste.wrapInject 決定單行要不要包 bracketed paste', () => {
  assert.deepEqual(M.injectPlan('/clear', BARE, { draft: true }), [{ d: '\x1b[200~/clear\x1b[201~', wait: 0 }, { d: '\r', wait: 120 }]);
  assert.ok(!M.injectPlan('hi', BARE, {}).some((s) => s.d === '\x13'), '沒有 stash：不送 \\x13');
  assert.deepEqual(M.injectPlan('hi', { ...TUI, paste: { wrapInject: true } }, { draft: false }), [{ d: '\x1b[200~hi\x1b[201~', wait: 0 }, { d: '\r', wait: 120 }]);
  assert.deepEqual(M.injectPlan('hi', { keys: {}, paste: { wrapInject: false } }, {}), [{ d: 'hi', wait: 0 }, { d: '\r', wait: 30 }]);
});

test('AC3.1 Ctrl+Enter／Shift+Enter：claude 送 Ctrl+X → 30ms → Ctrl+S、ESC+CR；沒有 sendNow 送一般 Enter', () => {
  assert.deepEqual(M.sendNowPlan(TUI), [{ d: '\x18', wait: 0 }, { d: '\x13', wait: 30 }]);
  assert.deepEqual(M.sendNowPlan(BARE), [{ d: '\r', wait: 0 }], '沒有 sendNow：不送 \\x18（gemini 會開外部編輯器）');
  assert.equal(M.newlineKey(TUI), '\x1b\r');
  assert.equal(M.newlineKey({ keys: {} }), null, '沒有換行鍵：交給 xterm');
  assert.equal(M.imagePasteOk(TUI), true); assert.equal(M.imagePasteOk(undefined), true);
  assert.equal(M.imagePasteOk({ paste: { imagePath: false } }), false, 'imagePath=false：不上傳、toast');
  // 手機鍵列「換行」：帶 tui 時查 profile；不帶照舊（既有 softkeys 測試）
  assert.equal(softKeySeq('newline', { tui: TUI }), '\x1b\r');
  assert.equal(softKeySeq('newline'), '\x1b\r');
  assert.equal(softKeySeq('newline', { tui: { keys: { newline: '\n' } } }), '\n');
  assert.equal(softKeySeq('newline', { tui: { keys: {} } }), '', 'profile 沒有換行鍵：不送');
  assert.equal(softKeySeq('enter', { tui: BARE }), '\r');
});

test('AC3.3：TuiProfile 沒有 compact → 壓縮對話被濾掉；有 compress 的 profile 只是多一筆對照，不會套到 compact', () => {
  const vis = M.actionsFor(BUILTIN_ACTIONS, BARE).map((a) => a.id);
  for (const id of ['b-compact', 'b-context', 'b-rename', 'b-effort', 'b-advisor']) assert.ok(!vis.includes(id), id);
  for (const id of ['b-mode', 'b-clear', 'b-model', 'b-explain', 'b-wrap']) assert.ok(vis.includes(id), id);
  assert.equal(M.resolveAction({ cmd: 'compact' }, BARE), null);
  assert.equal(M.tuiCommand(BARE, 'compact'), null); assert.equal(M.tuiCommand(TUI, 'compact'), '/compact');
  assert.equal(M.tuiCommand(undefined, 'compact'), null);
  assert.deepEqual(M.resolveAction({ cmd: 'compress' }, BARE), { text: '/compress', submit: true });
  assert.equal(M.resolveAction({ key: 'stash' }, BARE), null, '沒有的按鍵：不支援');
  assert.equal(M.resolveAction({ key: 'cycleMode' }, undefined), null, '沒有 profile：canonical 動作一律不顯示');
});

// 改動前 tabs.js 的 trackDraft，原樣抄來當參考實作：nextDraft（claude）在任何輸入序列上都要得到同一個結果
const CTRL_SEQ = /\x1b\[[0-9;?<>]*[ -/]*[@-~]|\x1b[O\x1b]?.?|[\x00-\x1f\x7f]/g;
function trackDraftBefore(tab, d) {
  const prev = tab.lastIn; tab.lastIn = d;
  if (d === '\x03') tab.draft = false;
  else if (d === '\x13') { if (prev !== '\x18') tab.draft = !tab.draft; }
  else if (d.replace(CTRL_SEQ, '')) tab.draft = true;
}
test('AC3.1 nextDraft（claude）＝改動前的 trackDraft', () => {
  const inputs = ['\x13', '\x18', '\x03', 'a', '\r', '\x1b[A', '\x1b[I', '\x1b\r', '\x1b[200~貼\x1b[201~', '\x7f', '注音', '\x1b', '\t'];
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let n = 0; n < 400; n++) {
    const a = { draft: [undefined, true, false][n % 3], lastIn: [undefined, '\x18', ''][n % 3] }; const b = { ...a };
    for (let k = 0; k < 12; k++) {
      const d = inputs[Math.floor(rnd() * inputs.length)];
      trackDraftBefore(a, d);
      const prev = b.lastIn; b.lastIn = d; b.draft = M.nextDraft(b.draft, prev, d, TUI);
      assert.equal(b.draft, a.draft, `第 ${n} 組第 ${k} 步 ${JSON.stringify(d)}`);
    }
  }
  // Ctrl+Enter 的和弦：\x18 之後的 \x13 不切換；單獨的 \x13 切換
  assert.equal(M.nextDraft(true, '\x18', '\x13', TUI), true);
  assert.equal(M.nextDraft(true, '', '\x13', TUI), false);
  assert.equal(M.nextDraft(undefined, '', '\x13', TUI), true, '還不知道 → 叫回暫存＝有草稿');
  // 沒有暫存鍵的 agent：\x13 只是控制字元，不動旗標
  assert.equal(M.nextDraft(false, '', '\x13', BARE), false);
});

test('runPlan：第一步同步送、之後每步在上一步送出後等 wait；計時器可注入', () => {
  const sent = []; const q = [];
  M.runPlan(M.injectPlan('/compact', TUI, {}), (d) => sent.push(d), (fn, ms) => q.push({ fn, ms }));
  assert.deepEqual(sent, ['\x13'], '暫存鍵同步送出（與改動前相同）');
  assert.deepEqual(q.map((x) => x.ms), [60]); q.shift().fn();
  assert.deepEqual(sent, ['\x13', '/compact']); assert.deepEqual(q.map((x) => x.ms), [30]); q.shift().fn();
  assert.deepEqual(sent, ['\x13', '/compact', '\r']); assert.equal(q.length, 0);
  const s2 = []; M.runPlan(M.injectPlan('hi', TUI, { draft: false }), (d) => s2.push(d), (fn, ms) => q.push({ fn, ms }));
  assert.deepEqual(s2, ['hi'], '沒有草稿：本文同步送出'); assert.deepEqual(q.map((x) => x.ms), [30]);
});

test('termInfo 帶 agent 與 tui（遠端前端拿同一份）；既有欄位不變', () => {
  const fake = () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} });
  const tm = new TermManager({ spawnFn: fake });
  const cwd = path.join(ROOT, 'proj'); fs.mkdirSync(cwd, { recursive: true });
  const t = tm.start({ cwd });
  const info = termInfo(t);
  assert.deepEqual(Object.keys(info), ['id', 'sessionId', 'cwd', 'title', 'model', 'startedAt', 'alive', 'exitCode', 'agent', 'tui']);
  assert.equal(info.agent, 'claude'); assert.equal(info.tui, TUI);
  assert.deepEqual(tm.list()[0], info);
  tm.killAll();
});

test('pty 追行：比對 tui.newSessionCommands；claude 只認整行剛好是 /clear', () => {
  const fake = () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} });
  const tm = new TermManager({ spawnFn: fake });
  const cwd = path.join(ROOT, 'proj2'); fs.mkdirSync(cwd, { recursive: true });
  const t = tm.start({ cwd });
  tm.write(t.id, '/clear 名稱\r'); assert.equal(t.clearedFrom, null, 'claude：帶參數不算（與改動前相同）');
  tm.write(t.id, '/clea\r'); assert.equal(t.clearedFrom, null);
  tm.write(t.id, '  /clear  \r'); assert.equal(t.clearedFrom, t.sessionId, '前後空白照舊 trim');
  tm._stopClearWatch(t);
  // 測試專用 profile：args=true 時帶參數也算、可以有多個指令
  t.tui = { ...BARE, newSessionCommands: [{ cmd: '/clear', args: true }, { cmd: '/new', args: false }] };
  tm.write(t.id, '/clear 名稱\r'); assert.equal(t.clearedFrom, t.sessionId); tm._stopClearWatch(t);
  tm.write(t.id, '/clearx\r'); assert.equal(t.clearedFrom, null, '要是整個指令字，不是前綴');
  tm.write(t.id, '/new\r'); assert.equal(t.clearedFrom, t.sessionId); tm._stopClearWatch(t);
  tm.write(t.id, '/new x\r'); assert.equal(t.clearedFrom, null);
  t.tui = { ...BARE, newSessionCommands: [] };
  tm.write(t.id, '/clear\r'); assert.equal(t.clearedFrom, null, '沒有會開新 session 的指令：不監看');
  tm.killAll();
});

// ── #84：codex 的 TuiProfile、ActionCatalog 與 /clear 追行 ──────────────────────────
const codex = agents.get('codex');
const { TUI: CODEX_TUI } = await import('../core/agents/codex/tui.js');
const { allActions } = await import('../core/actions.js');
const { state, settings } = await import('../core/settings.js');
const { SKILLS_DIR } = await import('../core/paths.js');

test('codex TuiProfile：沒有 stash／sendNow、換行 ESC+CR、Shift+Tab、wrapInject、imagePath、timing、/clear（可帶名稱）與 /new；整份凍結、可序列化', () => {
  assert.equal(codex.tui, CODEX_TUI);
  assert.deepEqual(CODEX_TUI, {
    keys: { newline: '\x1b\r', cycleMode: '\x1b[Z', interrupt: '\x1b' },
    paste: { wrapInject: true, imagePath: true },
    timing: { submitGapMs: 250 },
    newSessionCommands: [{ cmd: '/clear', args: true }, { cmd: '/new', args: false }],
    commands: { compact: '/compact', clear: '/clear', context: '/status', model: '/model', rename: '/rename', review: '/review', diff: '/diff' },
  });
  const frozen = (o) => Object.isFrozen(o) && Object.values(o).every((v) => !v || typeof v !== 'object' || frozen(v));
  assert.ok(frozen(CODEX_TUI) && frozen(codex.catalog));
  assert.deepEqual(JSON.parse(JSON.stringify(CODEX_TUI)), CODEX_TUI, '可序列化（隨 termInfo 送前端與遠端前端）');
  assert.equal(TUI.timing, undefined, 'claude 不寫 timing：沿用共用間隔');
  assert.equal(M.LEGACY_TUI.timing, undefined);
});

test('AC3.2（codex）：inject 不送 \\x13／\\x18、單行也包 bracketed paste、本文 → Enter 等 timing.submitGapMs；Ctrl+Enter 送 \\r；\\x13 不動草稿旗標', () => {
  for (const draft of [undefined, true, false]) {
    const plan = M.injectPlan('/compact', CODEX_TUI, { draft });
    assert.deepEqual(plan, [{ d: '\x1b[200~/compact\x1b[201~', wait: 0 }, { d: '\r', wait: 250 }], `draft=${draft}`);
    assert.ok(!plan.some((x) => /[\x13\x18]/.test(x.d)));
  }
  assert.deepEqual(M.injectPlan('a\nb', CODEX_TUI, {}), [{ d: '\x1b[200~a\nb\x1b[201~', wait: 0 }, { d: '\r', wait: 250 }], '多行同樣包、同樣間隔');
  assert.deepEqual(M.injectPlan('只填入', CODEX_TUI, { submit: false }), [{ d: '\x1b[200~只填入\x1b[201~', wait: 0 }], '只填入：不補 Enter');
  assert.deepEqual(M.sendNowPlan(CODEX_TUI), [{ d: '\r', wait: 0 }], 'Ctrl+Enter＝一般 Enter，不送 Ctrl+X Ctrl+S');
  assert.equal(M.newlineKey(CODEX_TUI), '\x1b\r');
  assert.equal(M.imagePasteOk(CODEX_TUI), true);
  assert.equal(M.nextDraft(false, '', '\x13', CODEX_TUI), false, '\\x13 不是暫存鍵');
  assert.equal(M.nextDraft(true, '\x18', '\x13', CODEX_TUI), true);
  assert.equal(M.resolveAction({ key: 'stash' }, CODEX_TUI), null);
  // timing 只蓋「本文 → Enter」：不合法的值退回共用值；claude 的位元組與間隔不變（上面 AC3.1 那幾題一字未改）
  assert.deepEqual(M.injectPlan('hi', { ...CODEX_TUI, timing: { submitGapMs: -1 } }, {}).at(-1).wait, M.SUBMIT_GAP_PASTE_MS);
  assert.deepEqual(M.injectPlan('hi', { paste: { wrapInject: false }, timing: {} }, {}).at(-1).wait, M.SUBMIT_GAP_MS);
  const sent = []; const q = [];
  M.runPlan(M.injectPlan('/clear', CODEX_TUI, { draft: true }), (d) => sent.push(d), (fn, ms) => q.push({ fn, ms }));
  assert.deepEqual(sent, ['\x1b[200~/clear\x1b[201~']); assert.deepEqual(q.map((x) => x.ms), [250]); q.shift().fn();
  assert.deepEqual(sent, ['\x1b[200~/clear\x1b[201~', '\r']);
});

test('「壓縮」「清空」「內容用量」：codex 分頁送 /compact／/clear／/status（codex 目錄與 claude 的 canonical 動作都一樣）；codex 不支援的不顯示', () => {
  const cat = codex.catalog.actions;
  const want = { 'x-compact': '/compact', 'x-clear': '/clear', 'x-status': '/status' };
  for (const [id, text] of Object.entries(want)) assert.deepEqual(M.resolveAction(cat.find((a) => a.id === id), CODEX_TUI), { text, submit: true }, id);
  // 同語意的 canonical：claude 的內建動作拿 codex 的 profile 解析也是同一個指令（資訊欄用量卡的「壓縮」、#usage 選單走 tuiCommand）
  for (const [id, text] of [['b-compact', '/compact'], ['b-clear', '/clear'], ['b-context', '/status']]) assert.equal(M.resolveAction(BUILTIN_ACTIONS.find((a) => a.id === id), CODEX_TUI).text, text, id);
  assert.equal(M.tuiCommand(CODEX_TUI, 'compact'), '/compact'); assert.equal(M.tuiCommand(CODEX_TUI, 'context'), '/status');
  for (const c of ['effort', 'advisor', 'color']) assert.equal(M.tuiCommand(CODEX_TUI, c), null, c);
  assert.deepEqual(M.resolveAction(cat.find((a) => a.id === 'x-mode'), CODEX_TUI), { key: '\x1b[Z' });
  // 目錄：canonical、id 不撞 claude、codex 才有的 /review、不收 /rollout／/new／/resume／/fork；每一項在 codex 上都解析得到
  assert.deepEqual(cat.map((a) => a.id), ['x-mode', 'x-compact', 'x-clear', 'x-status', 'x-model', 'x-rename', 'x-review', 'x-diff']);
  assert.ok(cat.every((a) => a.group === '對話' && (a.key || a.cmd) && !a.text && /^x-/.test(a.id)));
  assert.equal(M.actionsFor(cat, CODEX_TUI).length, cat.length, '全部看得到');
  assert.equal(M.resolveAction(cat.find((a) => a.id === 'x-review'), CODEX_TUI).text, '/review');
  const texts = Object.values(CODEX_TUI.commands);
  for (const c of ['/rollout', '/new', '/resume', '/fork']) assert.ok(!texts.includes(c), c);
  const icons = new Set([...fs.readFileSync(new URL('../web/icons.svg', import.meta.url), 'utf8').matchAll(/id="i-([a-z0-9-]+)"/g)].map((m) => m[1]));
  for (const a of cat) assert.ok(icons.has(a.icon), `圖示在 sprite：${a.icon}`);
  assert.ok(codex.catalog.defaultPins.every((id) => cat.some((a) => a.id === id) || ['b-terminal', 'b-relay'].includes(id)), 'defaultPins 只放 codex 自己的動作（外加 App 型動作「開 Terminal」）');
});

test('AC4.3：codex 的動作清單＝codex 目錄＋與 agent 無關的 App 動作＋自訂（不列 b-advisor 與 Skills）；pins 第一次用 defaultPins、之後用 pinsByAgent.codex；claude 那份不變', async () => {
  const sk = path.join(SKILLS_DIR, 'demo-skill'); fs.mkdirSync(sk, { recursive: true });
  fs.writeFileSync(path.join(sk, 'SKILL.md'), '---\nname: demo-skill\ndescription: 測試用\n---\n');
  await settings.update((d) => { d.pluginBase = 'full'; });
  await state.update((d) => { d.actions = [{ id: 'u-1', name: '我的', text: '你好', group: '自訂', submit: true }]; d.pinsByAgent = { claude: ['b-advisor', 'b-mode'] }; });
  const cx = await allActions('codex'), cl = await allActions('claude');
  const ids = cx.list.map((a) => a.id);
  assert.deepEqual(ids.slice(0, codex.catalog.actions.length), codex.catalog.actions.map((a) => a.id), '目錄在最前面、順序不變');
  for (const id of ['b-advisor', 'b-mode', 'b-compact', 'b-effort', 'skill-demo-skill']) assert.ok(!ids.includes(id), id);
  assert.ok(ids.includes('b-explain') && ids.includes('u-1'), 'App 動作與自訂動作照常');
  assert.ok(!cx.list.some((a) => a.skill), '沒有 Skills（caps.skillsDir=false）');
  assert.equal(cx.agent, 'codex'); assert.equal(cx.tui, CODEX_TUI);
  assert.deepEqual(cx.pins, [...codex.catalog.defaultPins], '沒存過＝codex 的 defaultPins');
  assert.ok(cl.list.some((a) => a.id === 'b-advisor') && cl.list.some((a) => a.id === 'skill-demo-skill'), 'claude 照舊有 b-advisor 與 Skills');
  assert.ok(!cl.list.some((a) => /^x-/.test(a.id)), 'claude 不列 codex 的目錄');
  assert.deepEqual(cl.pins, ['b-advisor', 'b-mode']);
  await state.update((d) => { d.pinsByAgent = { ...d.pinsByAgent, codex: ['x-review', 'b-advisor', 'u-1'] }; });
  assert.deepEqual((await allActions('codex')).pins, ['x-review', 'u-1'], 'pinsByAgent.codex；不在 codex 清單上的（b-advisor）不回');
  assert.deepEqual((await allActions('claude')).pins, ['b-advisor', 'b-mode'], '切回 claude＝pinsByAgent.claude');
  fs.rmSync(sk, { recursive: true, force: true });
});

test('tuiFor：分頁自己的 profile 優先；分頁標了別的 agent 而 /api/actions 還是上一個 agent 的時候不借用（#84 的缺口），舊 server 照舊', () => {
  assert.equal(M.tuiFor({ agent: 'codex', tui: CODEX_TUI }, TUI, 'claude'), CODEX_TUI);
  assert.equal(M.tuiFor({ agent: 'codex' }, TUI, 'claude'), null, '不同 agent：不送 claude 的按鍵');
  assert.equal(M.tuiFor({ agent: 'claude' }, TUI, 'claude'), TUI);
  assert.equal(M.tuiFor({}, TUI, 'claude'), TUI, '分頁沒有 agent（舊 server）');
  assert.equal(M.tuiFor({ agent: 'codex' }, TUI, undefined), TUI, '/api/actions 沒有 agent（舊 server）：照舊');
  assert.equal(M.tuiFor(null, CODEX_TUI, 'codex'), CODEX_TUI, '沒有作用中分頁：用 /api/actions 那份');
});

test('手機鍵列在 codex 分頁送的位元組＝本機鍵盤（同一份 profile）；遠端前端拿同一份 termInfo', () => {
  assert.equal(softKeySeq('newline', { tui: CODEX_TUI }), M.newlineKey(CODEX_TUI));
  assert.equal(softKeySeq('enter', { tui: CODEX_TUI }), '\r');
  assert.equal(softKeySeq('up', { tui: CODEX_TUI }), softKeySeq('up', { tui: TUI }), '方向鍵與 agent 無關');
  const tm = new TermManager({ spawnFn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
  const cwd = path.join(ROOT, 'proj-cx0'); fs.mkdirSync(cwd, { recursive: true });
  const t = tm.start({ agent: 'codex', cwd, bin: '/opt/fake/codex' });
  assert.equal(termInfo(t).agent, 'codex'); assert.equal(termInfo(t).tui, CODEX_TUI);
  tm.killAll();
});

test('AC3.4（追行）：codex 的 /clear、/clear 名稱、/new（含 inject 包的 bracketed paste）→ 快照並進入「下一句送出才計時」的監看；claude 照舊', () => {
  const writes = [];
  const tm = new TermManager({ spawnFn: () => ({ onData() {}, onExit() {}, write: (d) => writes.push(d), resize() {}, kill() {} }) });
  const cwd = path.join(ROOT, 'proj-cx'); fs.mkdirSync(cwd, { recursive: true });
  const t = tm.start({ agent: 'codex', sessionId: '11111111-2222-4333-8444-555555555555', cwd, bin: '/opt/fake/codex' }); // resume：已綁定
  assert.equal(t.newWatch, undefined);
  const hit = (seqs, label) => {
    for (const d of seqs) tm.write(t.id, d);
    assert.ok(t.newWatch, label); assert.equal(t.newWatch.from, t.sessionId); assert.equal(t.newWatch.reason, 'clear');
    assert.equal(t.newWatch.until, 0, '閒置：/clear 這下 Enter 不起算'); assert.equal(t.newWatch.timer, null);
    assert.equal(t.clearedFrom, null, '不走 claude 的 /clear 重綁'); assert.equal(t.clearTimer, null);
    tm._stopWatchNew(t);
  };
  hit(['\x1b[200~/clear\x1b[201~', '\r'], 'inject 送的 /clear（包 bracketed paste）');
  hit(['/', 'c', 'l', 'e', 'a', 'r', '\r'], '逐字打');
  hit(['\x1b[200~/clear 新的名稱\x1b[201~', '\x1b[I', '\r'], '帶名稱＋夾焦點回報');
  hit(['/new\r'], '/new');
  hit(['/clearx\x7f\r'], '退格');
  hit(['\x1b[200~/cl', 'ear\x1b[201~', '\r'], '一段貼上拆成兩次 write()');
  const miss = (seqs, label) => { for (const d of seqs) tm.write(t.id, d); assert.equal(t.newWatch, undefined, label); };
  t.newWatch = undefined;
  miss(['/clearx\r'], '不是整個指令字');
  miss(['/new x\r'], '/new 不收參數');
  miss(['\x1b[200~說明\n/clear\x1b[201~', '\r'], '多行貼上的最後一行剛好是 /clear：不算');
  miss(['\x1b[200~說明\n', '/clear\x1b[201~', '\r'], '多行貼上拆成兩次 write() 也不算');
  miss(['\x1b[200~說明\n/clear\r', 'x\x1b[201~', '\r'], '貼上內容裡的換行不是送出');
  miss(['/clear', '\x1b\r'], 'Alt+Enter 是換行不是送出');
  // 下一句送出才重拍快照、起算逾時（細節與真 rollout 的端到端在 agents-store.test.js）
  tm.write(t.id, '/clear\r'); assert.equal(t.newWatch.until, 0);
  tm.write(t.id, '下一句'); assert.equal(t.newWatch.until, 0);
  tm.write(t.id, '\r'); assert.ok(t.newWatch.until > Date.now(), '送出後開始計時');
  // 還沒綁到存檔（sessionId null）就 /clear：仍是第一次綁定（reason bind，前端不提示）
  const n = tm.start({ agent: 'codex', cwd, bin: '/opt/fake/codex' });
  tm.write(n.id, '/clear\r'); assert.equal(n.newWatch.reason, 'bind'); assert.equal(n.newWatch.from, null); assert.equal(n.newWatch.until, 0);
  // claude：貼上（bracketed paste）的 /clear 不觸發（不剝標記，與改動前相同）；打字的照舊進 _beginClearWatch
  const c = tm.start({ cwd });
  tm.write(c.id, '\x1b[200~/clear\x1b[201~'); tm.write(c.id, '\r'); assert.equal(c.clearedFrom, null);
  tm.write(c.id, '/clear\r'); assert.equal(c.clearedFrom, c.sessionId); assert.equal(c.newWatch, undefined);
  tm.killAll();
  assert.ok(writes.includes('\x1b[200~/clear\x1b[201~'), 'PTY 收到的位元組原樣（只有追行剝標記）');
});
