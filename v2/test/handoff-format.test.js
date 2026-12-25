// T-028 S3：接續格式新增「主題／目前」，舊名「目前狀態」「這輪做了」繼續接受；rule.md 與 resume 注入。
// 假 transcript＋spawnSync 跑 hook；HOME／USERPROFILE 指到拋棄式資料夾，不碰真的 ~/.claude（安全底線第 6 條）。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PLUGIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'handoff', 'claude');
const GUARD = path.join(PLUGIN, 'scripts', 'handoff-guard.cjs');
const RULE_SCRIPT = path.join(PLUGIN, 'scripts', 'handoff-rule.cjs');
const RULE_MD = path.join(PLUGIN, 'rule.md');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-hformat-'));
const SID = 's1';

let n = 0;
const entry = (o) => JSON.stringify({ isSidechain: false, timestamp: new Date(Date.parse('2026-12-14T00:00:00Z') + (++n) * 1000).toISOString(), ...o });
// 一輪：使用者一句話＋一次 Edit＋回覆（lam 會同時當 last_assistant_message）
function runGuard(lam) {
  const home = path.join(ROOT, `h${++n}`);
  const proj = path.join(home, 'proj');
  fs.mkdirSync(path.join(home, '.claude', 'handoff'), { recursive: true });
  fs.mkdirSync(proj, { recursive: true });
  const tp = path.join(home, 't.jsonl');
  fs.writeFileSync(tp, [
    entry({ type: 'user', message: { role: 'user', content: '做事' } }),
    entry({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'Edit', input: {} }] } }),
    entry({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] } }),
    entry({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: lam }] } }),
  ].join('\n') + '\n');
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: proj };
  delete env.CC_WB_SPEC_DEV;
  const r = spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ transcript_path: tp, session_id: SID, cwd: proj, stop_hook_active: false, last_assistant_message: lam }), env, encoding: 'utf8' });
  const file = path.join(home, '.claude', 'handoff', `${SID}.md`);
  return { out: r.stdout ? JSON.parse(r.stdout) : null, saved: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null };
}
const reply = (...lines) => `完成。\n\n📌 接續\n${lines.join('\n')}`;
const NEXT = '- 下一步：〔Claude〕跑測試';
const TODO = '- 待辦：無變動';

test('AC2.2 rule.md 門檻敘述和 TOOL_MIN／WRITE_TOOLS 一致', () => {
  const line2 = fs.readFileSync(RULE_MD, 'utf8').split(/\r?\n/)[1];
  assert.ok(!line2.includes('讀了很多檔案'), line2);
  assert.match(line2, /改檔／跑指令／派代理/);
  assert.match(line2, /4 次以上/);
  const src = fs.readFileSync(GUARD, 'utf8');
  assert.match(src, /TOOL_MIN = 4;/);
});

test('AC4.1 handoff-guard 接受新標籤「目前」', () => {
  const r = runGuard(reply('- 主題：修漏寫', '- 目前：做完 A，等 B', NEXT, TODO));
  assert.equal(r.out, null);
  assert.ok(r.saved && r.saved.includes('- 目前：做完 A，等 B'), '應存檔');
});

test('AC4.2 handoff-guard 繼續相容「目前狀態」「這輪做了」', () => {
  for (const label of ['目前狀態', '這輪做了']) {
    const r = runGuard(reply(`- ${label}：做完 A，等 B`, NEXT, TODO));
    assert.equal(r.out, null, label);
    assert.ok(r.saved && r.saved.includes(`- ${label}：做完 A，等 B`), `${label} 應存檔`);
  }
});

test('AC4.3 缺「目前」或超過 200 字時擋下並用新名提示', () => {
  const miss = runGuard(reply(NEXT, TODO));
  assert.equal(miss.out?.decision, 'block');
  assert.match(miss.out.reason, /缺「目前」/);
  const long = runGuard(reply(`- 目前：${'長'.repeat(201)}`, NEXT, TODO));
  assert.equal(long.out?.decision, 'block');
  assert.match(long.out.reason, /「目前」太長（201 字）/);
  for (const r of [miss, long]) {
    assert.ok(!r.out.reason.includes('目前狀態'), r.out.reason);
    assert.match(r.out.reason, /- 目前：…/, '範本也用新名');
  }
});

test('AC5.2 handoff-guard 不要求主題、也不檢查主題長度', () => {
  const none = runGuard(reply('- 目前：做完 A', NEXT, TODO));
  assert.equal(none.out, null);
  assert.ok(none.saved);
  const long = runGuard(reply(`- 主題：${'題'.repeat(50)}`, '- 目前：做完 A', NEXT, TODO));
  assert.equal(long.out, null);
  assert.ok(long.saved);
});

const cfg = path.join(ROOT, 'cfg'), proj = path.join(ROOT, 'proj');
fs.mkdirSync(cfg, { recursive: true }); fs.mkdirSync(proj, { recursive: true });
const runRule = (input) => spawnSync(process.execPath, [RULE_SCRIPT], { input: JSON.stringify(input), env: { ...process.env, CLAUDE_CONFIG_DIR: cfg, CLAUDE_PROJECT_DIR: proj }, encoding: 'utf8' }).stdout;

test('AC4.5 注入的規則範本改成主題／目前', () => {
  const out = runRule({ source: 'startup' });
  assert.match(out, /📌 接續\r?\n- 主題：/);
  assert.match(out, /- 目前：/);
  assert.ok(!out.includes('- 目前狀態'));
});

test('AC8.1 source=resume 時也注入新版規則', () => {
  const out = runRule({ source: 'resume' });
  assert.equal(out, fs.readFileSync(RULE_MD, 'utf8'));
  assert.ok(out.includes('- 目前：'));
});

test('AC8.2 CLAUDE.md 已含規則時 startup／resume 都不注入', () => {
  fs.writeFileSync(path.join(proj, 'CLAUDE.md'), '結尾附 📌 接續 小報告');
  try {
    assert.equal(runRule({ source: 'startup' }), '');
    assert.equal(runRule({ source: 'resume' }), '');
  } finally { fs.rmSync(path.join(proj, 'CLAUDE.md')); }
});
