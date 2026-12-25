// agent 徽章（T-002 #82，spec R6／D6／AC5.1）：adapter 宣告 badge → /api/agents 下發 → 前端 agents-map.js 的 badgeFor 決定畫不畫。
// 畫面（分頁、側欄、資訊欄）用 Electron 自檢驗；這裡守資料與畫不畫的規則（#92：啟用 ≥ 2，或這一列的 agent 不是唯一啟用的那個）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as agents from '../core/agents/index.js';
import { NAMES } from '../../tools/icons.mjs';

const web = await import('../web/js/agents-map.js');
const { agentInfo } = await import('../server/routes/agents.js');

const HEX = /^#[0-9A-Fa-f]{6}$/;
const se = (codexOn) => ({ agents: { claude: { enabled: true }, codex: { enabled: codexOn } } });

test('adapter 的 badge：claude＝bot #C06E50、codex＝square-terminal #6C81F1；label＝adapter 的 label', () => {
  assert.deepEqual({ ...agents.get('claude').badge }, { icon: 'bot', color: '#C06E50', label: 'Claude Code' });
  assert.deepEqual({ ...agents.get('codex').badge }, { icon: 'square-terminal', color: '#6C81F1', label: 'Codex CLI' });
  for (const a of agents.list()) {
    if (!a.badge) continue;
    assert.ok(NAMES.includes(a.badge.icon), `${a.id} 的圖示 ${a.badge.icon} 要在 tools/icons.mjs 的 NAMES 裡（icon() 找不到會靜靜退回 puzzle）`);
    assert.match(a.badge.color, HEX, `${a.id} 的顏色要是 #RRGGBB`);
    assert.equal(a.badge.label, a.label, `${a.id} 的 badge.label 沿用 adapter 的 label`);
    assert.ok(Object.isFrozen(a.badge), 'adapter 整個 deep freeze');
  }
});

test('sprite 裡有三家的徽章圖示（gemini 的 sparkle 先放進來，adapter 由 #87 宣告）', () => {
  for (const n of ['bot', 'square-terminal', 'sparkle']) assert.ok(NAMES.includes(n), n);
});

test('agentInfo：list 每一筆帶 adapter 的 badge（可序列化的副本）；沒宣告就沒有這個鍵', () => {
  const info = agentInfo();
  const byId = Object.fromEntries(info.list.map((a) => [a.id, a]));
  assert.deepEqual(byId.claude.badge, { icon: 'bot', color: '#C06E50', label: 'Claude Code' });
  assert.deepEqual(byId.codex.badge, { icon: 'square-terminal', color: '#6C81F1', label: 'Codex CLI' });
  assert.deepEqual(JSON.parse(JSON.stringify(info)), info, '可序列化');
  const bare = { id: 'bare', caps: {}, launch: () => ({}) };
  const injected = agentInfo({ registry: { list: () => [agents.get('claude'), bare] }, plugins: [] });
  assert.ok(!('badge' in injected.list[1]), '沒宣告 badge 的 adapter 不出現 badge 鍵');
});

test('badgeFor（#92）：啟用 ≥ 2，或這一列的 agent 不是唯一啟用的那個才畫；只啟用 claude 的 claude 列一律 null（畫面與現在相同）', () => {
  const info = agentInfo();
  assert.equal(web.badgeFor(info, se(false), 'claude'), null, '(a) 只啟用 claude：claude 列不畫');
  assert.deepEqual(web.badgeFor(info, { agents: {} }, 'claude'), web.badgeFor(info, se(true), 'claude'), '都沒啟用（R13：不再退回 claude）：還開著的 claude 分頁照樣看得出來');
  assert.equal(web.badgeFor(info, {}, 'claude'), null, '設定還沒載入＝當作只有 claude：不畫');
  assert.equal(web.badgeFor(info, se(false), undefined), null, '沒給 agent＝預設 agent，也不畫');
  assert.deepEqual(web.badgeFor(info, se(true), 'claude'), { icon: 'bot', color: '#C06E50', label: 'Claude Code' }, '(b) 啟用兩個：都畫');
  assert.deepEqual(web.badgeFor(info, se(true), 'codex'), { icon: 'square-terminal', color: '#6C81F1', label: 'Codex CLI' });
  // (c) 停用 codex 後，還開著的 codex 分頁／側欄 codex 列照樣看得出來；claude 列不畫
  assert.deepEqual(web.badgeFor(info, se(false), 'codex'), { icon: 'square-terminal', color: '#6C81F1', label: 'Codex CLI' }, '(c) 只啟用 claude：codex 列仍畫');
  assert.deepEqual(web.badgeFor(info, { agents: {} }, 'codex'), web.badgeFor(info, se(true), 'codex'), '都沒啟用：codex 列仍畫');
  // 只啟用 codex：唯一啟用的是 codex → codex 列不畫、claude 列畫
  const onlyCodex = { agents: { claude: { enabled: false }, codex: { enabled: true } } };
  assert.equal(web.badgeFor(info, onlyCodex, 'codex'), null, '只啟用 codex：codex 列不畫');
  assert.deepEqual(web.badgeFor(info, onlyCodex, 'claude'), web.badgeFor(info, se(true), 'claude'), '只啟用 codex：claude 列畫');
  // 規則逐格：畫 ⇔ 啟用 ≥ 2 或 這一列的 agent 不是唯一啟用的那個
  for (const s of [se(false), se(true), { agents: {} }, onlyCodex]) for (const ag of ['claude', 'codex']) {
    const on = web.enabledAgents(info, s);
    assert.equal(web.badgeFor(info, s, ag) !== null, on.length > 1 || on[0] !== ag, `${JSON.stringify(s)} ${ag}`);
  }
});

test('badgeKey（#92）：徽章畫法只取決於啟用的 agent 集合——app.js 在它變了才重畫分頁與資訊欄', () => {
  const info = agentInfo();
  assert.equal(web.badgeKey(info, se(false)), web.badgeKey(info, {}), '只啟用 claude 與設定還沒載入（當作只有 claude）畫法相同');
  assert.notEqual(web.badgeKey(info, se(false)), web.badgeKey(info, { agents: {} }), '都沒啟用（R13）不再等於只啟用 claude');
  assert.notEqual(web.badgeKey(info, se(false)), web.badgeKey(info, se(true)));
  assert.notEqual(web.badgeKey(info, se(false)), web.badgeKey(info, { agents: { claude: { enabled: false }, codex: { enabled: true } } }), '{claude}→{codex} 不是 ≥2 的翻轉，但徽章要換');
  assert.equal(web.badgeKey(info, se(true)), web.badgeKey(info, { agents: { codex: { enabled: true }, claude: { enabled: true } } }), '順序不影響');
});

test('badgeFor：沒給 agent（舊記錄、舊 server）＝LEGACY_AGENT（claude）；不認得、沒宣告、還沒載入、顏色不合格都回 null', () => {
  const info = agentInfo();
  assert.deepEqual(web.badgeFor(info, se(true), undefined), web.badgeFor(info, se(true), 'claude'));
  assert.deepEqual(web.badgeFor(info, se(true), null), web.badgeFor(info, se(true), 'claude'));
  assert.equal(web.badgeFor(info, se(true), 'nope'), null);
  assert.equal(web.badgeFor({ default: 'claude', list: [], plugins: {} }, se(true), 'claude'), null, '還沒載入（S.agents 的初值）');
  assert.equal(web.badgeFor(undefined, se(true), 'claude'), null);
  const two = (badge) => ({ default: 'claude', list: [{ id: 'claude', badge }, { id: 'codex', badge: { icon: 'square-terminal', color: '#6C81F1', label: 'Codex CLI' } }] });
  assert.equal(web.badgeFor(two(undefined), se(true), 'claude'), null, '沒宣告 badge');
  // 顏色會寫進 style（--agent-color）：只收 #hex，其他一律不畫
  for (const color of ['red', 'url(x)', '#C06E50; background:red', '#C06', '#C06E50FF', '', null]) assert.equal(web.badgeFor(two({ icon: 'bot', color, label: 'x' }), se(true), 'claude'), null, String(color));
  assert.equal(web.badgeFor(two({ icon: '', color: '#C06E50', label: 'x' }), se(true), 'claude'), null, '沒有圖示名稱');
  assert.deepEqual(web.badgeFor(two({ icon: 'bot', color: '#C06E50' }), se(true), 'claude'), { icon: 'bot', color: '#C06E50', label: 'claude' }, '沒有 label 退回 id');
});

test('exitNotice（#92，spec R6）：終端結束訊息用 adapter 的 label（全名），不是 agent id；沒給 agent＝LEGACY_AGENT；不認得的退回 id', () => {
  const info = agentInfo();
  assert.equal(web.exitNotice(info, 'codex', 0), '[Codex CLI 已結束 code=0]　關閉分頁，或從側欄再開一次即可接續');
  assert.equal(web.exitNotice(info, 'claude', 1), '[Claude Code 已結束 code=1]　關閉分頁，或從側欄再開一次即可接續');
  assert.equal(web.exitNotice(info, undefined, 0), web.exitNotice(info, 'claude', 0), '舊 server 沒帶 agent');
  assert.equal(web.exitNotice(info, 'nope', 2), '[nope 已結束 code=2]　關閉分頁，或從側欄再開一次即可接續');
  assert.equal(web.exitNotice({ default: 'claude', list: [] }, 'codex', 0), '[codex 已結束 code=0]　關閉分頁，或從側欄再開一次即可接續', '/api/agents 還沒載入：退回 id');
});

test('preloadTargets（#92）：預先載入已啟用、不是目前分頁、快取沒有的 agent；只啟用 claude 時一個都不載', () => {
  const info = agentInfo();
  assert.deepEqual(web.preloadTargets(info, se(false), 'claude'), [], '只啟用 claude：不多發請求');
  assert.deepEqual(web.preloadTargets({ default: 'claude', list: [] }, se(true), 'claude'), [], '/api/agents 還沒載入：不載');
  assert.deepEqual(web.preloadTargets(info, se(true), 'claude'), ['codex']);
  assert.deepEqual(web.preloadTargets(info, se(true), 'codex'), ['claude'], '目前在 codex 分頁：預先載入 claude 的');
  assert.deepEqual(web.preloadTargets(info, se(true), 'claude', (id) => id === 'codex'), [], '快取已有就不再載');
  assert.deepEqual(web.preloadTargets(info, se(false), 'codex'), ['claude'], '停用 codex 後還停在 codex 分頁：claude 的照樣載');
});
