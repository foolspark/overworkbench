// T-028 S1：handoff-guard 補寫輪（stop_hook_active）仍沒附「📌 接續」時，在接續檔 frontmatter 記下 missed 標記。
// 假 transcript＋spawnSync 跑 hook；HOME／USERPROFILE 指到拋棄式資料夾，不碰真的 ~/.claude/handoff（安全底線第 6 條）。
// Stop hook 回饋項目的形狀照 H4 在本機 transcript 查到的真實樣本（證據 docs/specs/T-028_evidence/S1-H4-hook-feedback-shape.txt）：
// type=user、isMeta=true、content 是以「Stop hook feedback:\n」開頭的字串、帶 timestamp。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'handoff', 'claude', 'scripts', 'handoff-guard.cjs');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-hmissed-'));
const SID = 's1';

let clock = Date.parse('2026-12-14T00:00:00.000Z');
const ts = () => new Date((clock += 1000)).toISOString();
const user = (content, extra = {}) => ({ type: 'user', isSidechain: false, message: { role: 'user', content }, timestamp: ts(), ...extra });
const tool = (name, input = {}) => ({ type: 'tool_use', id: 'tu' + Math.random().toString(36).slice(2), name, input });
const text = (t) => ({ type: 'text', text: t });
const asst = (...blocks) => ({ type: 'assistant', isSidechain: false, message: { role: 'assistant', content: blocks }, timestamp: ts() });
const result = () => user([{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }]);
const feedback = () => user('Stop hook feedback:\n這輪有動手但回覆結尾沒有接續小報告。請在結尾補上（不重述過程）：\n📌 接續\n- 目前狀態：…', { isMeta: true });
const calls = (...tools) => tools.flatMap((t) => [asst(t), result()]);
const HANDOFF = '報告寫好了。\n\n📌 接續\n- 目前狀態：做完第一輪\n- 下一步：〔Claude〕接著做第二輪';

let n = 0;
// 每個案例一個拋棄式 HOME（裡面放 .claude/handoff）與專案資料夾
function world() {
  const home = path.join(ROOT, `h${++n}`);
  const out = path.join(home, '.claude', 'handoff');
  const proj = path.join(home, 'proj');
  fs.mkdirSync(out, { recursive: true });
  fs.mkdirSync(proj, { recursive: true });
  return { home, out, proj, file: path.join(out, `${SID}.md`) };
}
function run(w, entries, { active = false, lam } = {}) {
  const tp = path.join(w.home, `t${++n}.jsonl`);
  fs.writeFileSync(tp, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const env = { ...process.env, HOME: w.home, USERPROFILE: w.home, CLAUDE_PROJECT_DIR: w.proj };
  delete env.CC_WB_SPEC_DEV;
  const input = JSON.stringify({ transcript_path: tp, session_id: SID, cwd: w.proj, stop_hook_active: active, hook_event_name: 'Stop', ...(lam !== undefined ? { last_assistant_message: lam } : {}) });
  const r = spawnSync(process.execPath, [SCRIPT], { input, env, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, out: r.stdout ? JSON.parse(r.stdout) : null };
}
// 上一輪存的接續檔：frontmatter 依序 session/cwd/updated/issues
const seedText = (extra = '') => `---\nsession: ${SID}\ncwd: C:/p\nupdated: 2026-12-13T00:00:00.000Z\n${extra}issues: T-1\n---\n📌 接續\n- 目前狀態：上一輪\n- 下一步：〔Claude〕繼續\n`;
const seed = (w, extra) => { const s = seedText(extra); fs.writeFileSync(w.file, s, 'utf8'); return Buffer.from(s, 'utf8'); };
const missedLines = (s) => s.split('\n').filter((l) => /^missed:/.test(l));
const listDir = (d) => fs.readdirSync(d).sort();

test('AC1.1 補寫輪仍沒附接續（中間夾 hook 回饋）：stdout 為空、只在 frontmatter 加 missed 一行', () => {
  const w = world();
  const orig = seed(w);
  const t0 = Date.now();
  const first = [user('幫我改 a.js'), ...calls(tool('Edit', { file_path: 'a.js' })), asst(text('改好了'))];
  const r1 = run(w, first, { active: false, lam: '改好了' });
  assert.equal(r1.out?.decision, 'block', '第一次 Stop 要求附接續');
  const again = [...first, feedback(), asst(text('補了說明，但還是沒附'))];
  const r2 = run(w, again, { active: true, lam: '補了說明，但還是沒附' });
  assert.equal(r2.stdout, '');
  assert.equal(r2.status, 0);
  const now = fs.readFileSync(w.file, 'utf8');
  const lines = now.split('\n');
  const ms = missedLines(now);
  assert.equal(ms.length, 1, now);
  const at = lines.findIndex((l) => /^missed:/.test(l));
  assert.match(lines[at - 1], /^updated:/, 'missed 緊接在 updated 之後');
  const iso = ms[0].replace(/^missed:\s*/, '');
  assert.ok(!Number.isNaN(Date.parse(iso)), iso);
  assert.ok(Date.parse(iso) >= t0 - 1, `${iso} 不早於測試開始`);
  assert.ok(Buffer.from(lines.filter((_, i) => i !== at).join('\n'), 'utf8').equals(orig), '拿掉 missed 後和原檔逐位元組相同');
  assert.deepEqual(listDir(w.out), [`${SID}.md`], '沒有殘留暫存檔');
});

test('AC1.2 同輪已存過接續、中間夾 hook 回饋，補寫輪只補報告時不寫 missed', () => {
  const w = world();
  seed(w);
  const first = [user('做第一輪'), ...calls(tool('Edit', { file_path: 'a.js' })), asst(text(HANDOFF))];
  const r1 = run(w, first, { active: false, lam: HANDOFF });
  assert.equal(r1.stdout, '', '接續格式合格、不擋');
  const saved = fs.readFileSync(w.file);
  assert.match(saved.toString('utf8'), /做完第一輪/);
  const again = [...first, feedback(), ...calls(tool('Edit', { file_path: 'docs/specs/T-9_報告.html' })), asst(text('報告補好了'))];
  const r2 = run(w, again, { active: true, lam: '報告補好了' });
  assert.equal(r2.stdout, '');
  const now = fs.readFileSync(w.file);
  assert.equal(missedLines(now.toString('utf8')).length, 0);
  assert.ok(now.equals(saved), 'updated 與本文和第一次 Stop 存檔後逐字相同');
});

test('AC1.3 條件③掃描本輪 assistant 文字、排除非真實使用者項目，找不到起點或沒動手時不寫 missed', () => {
  // 甲：較早的 assistant 文字已附 📌，之後夾 hook 回饋
  const a = world(); seed(a);
  const ra = run(a, [user('做事'), ...calls(tool('Edit', { file_path: 'a.js' })), asst(text(HANDOFF)), feedback(), asst(text('補充'))], { active: true, lam: '補充' });
  assert.equal(ra.stdout, '');
  assert.equal(missedLines(fs.readFileSync(a.file, 'utf8')).length, 0, '甲：本輪已附過接續，不寫 missed');
  // 乙：isMeta 與 <command-name> 包裝的 user 項目不是本輪起點
  const b = world(); seed(b);
  const rb = run(b, [
    user('做事'), ...calls(tool('Edit', { file_path: 'a.js' })),
    user('Caveat: The messages below were generated by the user while running local commands.', { isMeta: true }),
    user('<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>'),
    asst(text('好了')),
  ], { active: true, lam: '好了' });
  assert.equal(rb.stdout, '');
  assert.equal(missedLines(fs.readFileSync(b.file, 'utf8')).length, 1, '乙：isMeta 與指令包裝項目沒被當成起點');
  // 丙：本輪起點落在讀取窗口（檔尾 1MB）外
  const c = world(); seed(c);
  const filler = Array.from({ length: 12 }, () => asst(text('x'.repeat(100 * 1024))));
  const rc = run(c, [user('做事'), ...filler, ...calls(tool('Edit', { file_path: 'a.js' })), asst(text('好了'))], { active: true, lam: '好了' });
  assert.equal(rc.stdout, '');
  assert.equal(missedLines(fs.readFileSync(c.file, 'utf8')).length, 0, '丙：無法判定時不寫');
  // 丁：只有 3 次 Read，沒動手
  const d = world(); const origD = seed(d);
  const rd = run(d, [user('看看'), ...calls(tool('Read'), tool('Read'), tool('Read')), asst(text('看完了'))], { active: true, lam: '看完了' });
  assert.equal(rd.stdout, '');
  assert.ok(fs.readFileSync(d.file).equals(origD), '丁：沒動手時檔案逐位元組不變');
});

test('AC1.3 補充：tool_result、<local-command-stdout>、中斷標記也不是本輪起點', () => {
  const w = world(); seed(w);
  const r = run(w, [
    user('做事'), ...calls(tool('Edit', { file_path: 'a.js' })),
    user('<local-command-stdout>ok</local-command-stdout>'),
    user([{ type: 'text', text: '[Request interrupted by user]' }]),
    asst(text('好了')),
  ], { active: true, lam: '好了' });
  assert.equal(r.stdout, '');
  assert.equal(missedLines(fs.readFileSync(w.file, 'utf8')).length, 1);
});

test('AC1.4 接續檔不存在時補寫輪不建任何檔', () => {
  const w = world();
  fs.writeFileSync(path.join(w.out, 'other.md'), 'x');
  const before = listDir(w.out);
  const r = run(w, [user('做事'), ...calls(tool('Edit', { file_path: 'a.js' })), asst(text('好了')), feedback(), asst(text('還是沒附'))], { active: true, lam: '還是沒附' });
  assert.equal(r.stdout, '');
  assert.equal(r.status, 0);
  assert.deepEqual(listDir(w.out), before);
});

test('AC1.6 missed 重記時替換、正常存檔時清掉', () => {
  const w = world();
  seed(w, 'missed: 2026-12-14T01:00:00.000Z\n');
  const t0 = Date.now();
  const turn = [user('做事'), ...calls(tool('Edit', { file_path: 'a.js' })), asst(text('好了')), feedback(), asst(text('還是沒附'))];
  assert.equal(run(w, turn, { active: true, lam: '還是沒附' }).stdout, '');
  const s1 = fs.readFileSync(w.file, 'utf8');
  const ms = missedLines(s1);
  assert.equal(ms.length, 1, s1);
  assert.notEqual(ms[0], 'missed: 2026-12-14T01:00:00.000Z', '替換成新的時間');
  assert.ok(Date.parse(ms[0].replace(/^missed:\s*/, '')) >= t0 - 1, ms[0]);
  // ②新的一輪附了合格接續，走正常 save()（B5：本文只留最新一輪、issues 兩輪聯集）
  fs.writeFileSync(path.join(w.proj, 'ISSUES.md'), '- [ ] T-2 〔負責：Claude〕〔執行〕第二輪｜優先：低｜下一步：做｜完成：好\n');
  const block = '做完了。\n\n📌 接續\n- 目前狀態：第二輪完成\n- 下一步：〔Claude〕收尾\n- 待辦：\n  - [ ] T-2 〔負責：Claude〕〔執行〕第二輪｜優先：低｜下一步：做｜完成：好';
  const r = run(w, [user('第二輪'), ...calls(tool('Edit', { file_path: 'b.js' })), asst(text(block))], { active: false, lam: block });
  assert.equal(r.stdout, '', r.stdout);
  const s2 = fs.readFileSync(w.file, 'utf8');
  assert.equal(missedLines(s2).length, 0, s2);
  const upd = (s2.match(/^updated:\s*(.*)$/m) || [])[1];
  assert.ok(Date.parse(upd) >= t0 - 1, `updated 是新的時間：${upd}`);
  assert.equal((s2.match(/^issues:\s*(.*)$/m) || [])[1], 'T-1, T-2');
  assert.ok(s2.includes('第二輪完成') && !s2.includes('上一輪'), '本文只留最新一輪');
});

test('AC1.7 寫 missed 失敗時 fail-open 放行、原檔不變、不留暫存檔', () => {
  const turn = () => [user('做事'), ...calls(tool('Edit', { file_path: 'a.js' })), asst(text('好了')), feedback(), asst(text('還是沒附'))];
  // 甲：唯讀檔（H12：Windows 上 rename 覆蓋與直接寫入都會 EPERM）
  const a = world();
  const orig = seed(a);
  fs.chmodSync(a.file, 0o444);
  // POSIX 上唯讀檔擋不住 rename 覆蓋（看的是資料夾權限），資料夾也設唯讀才寫不進去
  if (process.platform !== 'win32') fs.chmodSync(a.out, 0o555);
  try {
    const r = run(a, turn(), { active: true, lam: '還是沒附' });
    assert.equal(r.stdout, '');
    assert.equal(r.status, 0);
    assert.doesNotMatch(r.stderr, /Error|at .+:\d+:\d+/, r.stderr);
    assert.ok(fs.readFileSync(a.file).equals(orig), '甲：原檔逐位元組不變');
    assert.deepEqual(listDir(a.out), [`${SID}.md`], '甲：沒有殘留暫存檔');
  } finally {
    if (process.platform !== 'win32') fs.chmodSync(a.out, 0o755);
    fs.chmodSync(a.file, 0o644);
  }
  // 乙：<sid>.md 是同名目錄
  const b = world();
  fs.mkdirSync(b.file);
  const r = run(b, turn(), { active: true, lam: '還是沒附' });
  assert.equal(r.stdout, '');
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.stderr, /Error|at .+:\d+:\d+/, r.stderr);
  assert.deepEqual(listDir(b.out), [`${SID}.md`], '乙：沒有殘留暫存檔');
});

test('AC2.1 門檻不變：3 次唯讀不擋、4 次擋、1 次 Agent 擋', () => {
  const w = world();
  const r3 = run(w, [user('看'), ...calls(tool('Read'), tool('Read'), tool('Read')), asst(text('看完'))], { lam: '看完' });
  assert.equal(r3.stdout, '');
  const r4 = run(w, [user('看'), ...calls(tool('Read'), tool('Read'), tool('Read'), tool('Grep')), asst(text('看完'))], { lam: '看完' });
  assert.equal(r4.out?.decision, 'block');
  const ra = run(w, [user('派'), ...calls(tool('Agent', { prompt: 'x' })), asst(text('派完'))], { lam: '派完' });
  assert.equal(ra.out?.decision, 'block');
});
