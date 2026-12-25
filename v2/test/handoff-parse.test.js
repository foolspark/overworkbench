// T-028 S4：App 端解析接續——「目前／主題」相容、保留換行、loadHandoffs 讀寫入時間與 missed（含最後送出時間過濾）。
// parseHandoff 是純函式；scanAll 部分在拋棄式 CC_HOME 裡跑（不碰真的 ~/.claude，安全底線第 6 條）。
import './fake-env.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-hparse-'));
process.env.CC_HOME = HOME;
process.env.HOME = process.env.USERPROFILE = path.join(HOME, 'userhome'); fs.mkdirSync(process.env.HOME); delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_NO_UPDATE_CHECK = '1'; process.env.CC_NO_FIRST_RUN = '1';
const P = await import('../core/paths.js');
const conv = await import('../core/conversations.js');
const { HANDOFF_NEW, HANDOFF_OLD } = await import('./fixtures.js');

const CWD = path.join(HOME, 'work', 'proj');
before(() => { fs.mkdirSync(P.PROJECTS_DIR, { recursive: true }); fs.mkdirSync(CWD, { recursive: true }); fs.mkdirSync(P.HANDOFF_DIR, { recursive: true }); });
after(() => { fs.rmSync(HOME, { recursive: true, force: true }); });

const withBody = (...lines) => ['📌 接續', ...lines].join('\n');

test('AC4.4 parseHandoff 認「目前」且先比對長名稱，舊格式不會被解析成「狀態：…」', () => {
  const n = conv.parseHandoff(withBody('- 目前：甲', '- 下一步：〔我〕要繼續嗎？（是／否）'));
  const o1 = conv.parseHandoff(withBody('- 目前狀態：乙', '- 下一步：〔我〕要繼續嗎？（是／否）'));
  const o2 = conv.parseHandoff(withBody('- 這輪做了：丙', '- 下一步：〔我〕要繼續嗎？（是／否）'));
  assert.equal(n.done, '甲'); assert.equal(o1.done, '乙'); assert.equal(o2.done, '丙');
  assert.ok(!o1.done.startsWith('狀態'));
  for (const h of [n, o1, o2]) {
    assert.equal(h.next, '〔我〕要繼續嗎？（是／否）');
    assert.equal(h.step.owner, 'me'); assert.equal(h.steps.length, 1);
    assert.deepEqual(h.issues, []); assert.equal(h.structured, true);
  }
});

test('AC5.1 parseHandoff 解析主題成 topic，沒寫時為 null', () => {
  const a = conv.parseHandoff(withBody('- 主題：接續修漏寫與排版', '- 目前：甲', '- 下一步：〔Claude〕做乙'));
  assert.equal(a.topic, '接續修漏寫與排版'); assert.equal(a.done, '甲');
  assert.equal(a.next, '〔Claude〕做乙');
  const b = conv.parseHandoff(withBody('- 目前狀態：甲', '- 下一步：〔Claude〕做乙'));
  assert.equal(b.topic, null); assert.equal(b.done, '甲'); assert.equal(b.next, '〔Claude〕做乙');
  // 舊格式的 HANDOFF_OLD 沒有主題
  assert.equal(conv.parseHandoff(HANDOFF_OLD).topic, null);
  assert.equal(conv.parseHandoff(HANDOFF_NEW).topic, '設定頁與終端的 bug 收尾');
});

test('AC6.1 parseHandoff 解析多行「目前」時保留換行', () => {
  const h = conv.parseHandoff(withBody('- 目前：第一行', '  第二行', '- 下一步：〔Claude〕做乙'));
  assert.equal(h.done, '第一行\n第二行');
  assert.equal(h.next, '〔Claude〕做乙');
});

test('AC6.3 單行「目前」不會多出換行，也不吃掉下一段', () => {
  const h = conv.parseHandoff(withBody('- 目前：甲', '- 下一步：乙'));
  assert.equal(h.done, '甲'); assert.ok(!h.done.includes('\n')); assert.equal(h.next, '乙');
});

// 造一筆對話（最後一則使用者送出時間 promptTs）＋接續檔
const sid = (n) => `99999999-0000-4000-8000-${String(n).padStart(12, '0')}`;
function put(n, promptTs, fmLines) {
  const id = sid(n);
  const dir = path.join(P.PROJECTS_DIR, P.folderOf(CWD)); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), [
    { type: 'user', sessionId: id, cwd: CWD, timestamp: '2026-12-14T00:00:00.000Z', message: { role: 'user', content: '開始' } },
    { type: 'user', sessionId: id, cwd: CWD, timestamp: promptTs, message: { role: 'user', content: '做事' } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const f = path.join(P.HANDOFF_DIR, `${id}.md`);
  fs.writeFileSync(f, `---\nsession: ${id}\n${fmLines.join('\n')}\n---\n📌 接續\n- 目前：甲\n- 下一步：乙\n`);
  return { id, f };
}
const find = async (id) => (await conv.scanAll({ handoff: true })).find((s) => s.id === id);

test('AC7.1 loadHandoffs 從 frontmatter 帶出 updatedAt／missedAt', async () => {
  const { id, f } = put(1, '2026-12-14T01:30:00.000Z', ['updated: 2026-12-14T01:00:00.000Z', 'missed: 2026-12-14T02:00:00.000Z']);
  const a = await find(id);
  assert.equal(a.handoff.updatedAt, '2026-12-14T01:00:00.000Z');
  assert.equal(a.handoff.missedAt, '2026-12-14T02:00:00.000Z');
  const st = fs.statSync(f);
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('02:00:00.000Z', '03:00:00.000Z'));
  const t = new Date(st.mtimeMs + 2000); fs.utimesSync(f, t, t);
  const b = await find(id);
  assert.equal(b.handoff.missedAt, '2026-12-14T03:00:00.000Z', '快取鍵仍用 mtimeMs，改寫後會重讀');
  assert.equal(b.handoff.updatedAt, '2026-12-14T01:00:00.000Z');
});

test('AC7.2 missed 不晚於 updated 或早於最後送出時間時 missedAt 為 null，寫入時間不取 mtime', async () => {
  const a = put(2, '2026-12-14T00:30:00.000Z', ['updated: 2026-12-14T01:00:00.000Z', 'missed: 2026-12-14T00:50:00.000Z']);
  const ha = (await find(a.id)).handoff; assert.equal(ha.missedAt, null); assert.equal(ha.updatedAt, '2026-12-14T01:00:00.000Z');
  const b = put(3, '2026-12-14T00:30:00.000Z', []);
  const hb = (await find(b.id)).handoff; assert.equal(hb.updatedAt, null); assert.equal(hb.missedAt, null);
  const c = put(4, '2026-12-14T03:00:00.000Z', ['updated: 2026-12-14T01:00:00.000Z', 'missed: 2026-12-14T02:00:00.000Z']);
  const hc = (await find(c.id)).handoff; assert.equal(hc.missedAt, null); assert.equal(hc.updatedAt, '2026-12-14T01:00:00.000Z');
});
