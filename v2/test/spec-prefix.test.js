// CC-49：專案編號前綴（docs/specs/.ticket-prefix）——讀前綴、suggestTicketId 依前綴往下編、hook 與核心對同一組案例建議同一號
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPrefix } from '../core/spec/flow/prefix.js';
import { suggestTicketId } from '../core/spec/flow/pipeline.js';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc49-prefix-'));
after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* Windows 偶爾還鎖著 */ } });
let n = 0;
// 造一個專案：prefix＝.ticket-prefix 的內容（undefined＝沒有這個檔），specs＝docs/specs 的檔名，issues＝ISSUES.md 內容
function proj({ prefix, specs = [], issues } = {}) {
  const dir = path.join(ROOT, `p${++n}`);
  fs.mkdirSync(path.join(dir, 'docs', 'specs'), { recursive: true });
  if (prefix !== undefined) fs.writeFileSync(path.join(dir, 'docs', 'specs', '.ticket-prefix'), prefix);
  for (const f of specs) fs.writeFileSync(path.join(dir, 'docs', 'specs', f), '# x');
  if (issues !== undefined) fs.writeFileSync(path.join(dir, 'ISSUES.md'), issues);
  return dir;
}

test('AC1.1 讀得到專案前綴並轉成大寫', () => {
  assert.equal(readPrefix(proj({ prefix: 'wb\n' })), 'WB');
  assert.equal(readPrefix(proj({ prefix: '  Ab12 \r\n' })), 'AB12');
});

test('AC1.2 沒設定或格式不合都當成沒設定', () => {
  assert.equal(readPrefix(proj()), null);
  assert.equal(readPrefix(proj({ prefix: '' })), null);
  assert.equal(readPrefix(proj({ prefix: '1AB' })), null);
  assert.equal(readPrefix(proj({ prefix: 'ABCDEFGHIJKLM' })), null);
  assert.equal(readPrefix(proj({ prefix: 'A-B' })), null);
  assert.equal(readPrefix(path.join(ROOT, 'nope')), null);
});

test('AC2.1 有前綴時只看同前綴的號往下編', () => {
  const dir = proj({ prefix: 'WB', specs: ['T-007_舊.md', 'WB-002_x.md'], issues: '# ISSUES\n- [ ] WB-004 〔我〕〔執行〕甲｜優先：中\n- [ ] CC-9 〔我〕〔執行〕乙｜優先：中\n' });
  assert.equal(suggestTicketId(dir, { taken: ['WB-005', 'T-030'] }), 'WB-006');
  assert.equal(suggestTicketId(dir), 'WB-005');
});

test('AC2.2 換前綴後從 001 開始，不接舊 T 的號', () => {
  const dir = proj({ prefix: 'WB', specs: ['T-001_a.md', 'T-002_b.md', 'T-007_c.md'] });
  assert.equal(suggestTicketId(dir), 'WB-001');
});

test('AC2.3 沒設定前綴時照舊建議 T-', () => {
  const dir = proj({ specs: ['T-001_舊.md', 'WB-009_x.md'], issues: '# ISSUES\n- [x] T-002 〔我〕〔bug〕無關｜優先：高\n- [ ] CC-9 〔我〕〔執行〕別的前綴\n' });
  assert.equal(suggestTicketId(dir), 'T-003');
  assert.equal(suggestTicketId(dir, { taken: ['T-004'] }), 'T-005');
  assert.equal(suggestTicketId(proj({ prefix: '1AB', specs: ['T-001_a.md'] })), 'T-002', '格式不合的前綴當成沒設定');
});

// ── S3：表單的純邏輯（web/js/spec-prefix-map.js）：placeholder／commit 標記預覽依前綴、前端先擋格式不合 ──
test('AC3.4 純邏輯：預覽與 placeholder 依前綴，沒設定是 T', async () => {
  const { sampleId, tagText, prefixError } = await import('../web/js/spec-prefix-map.js');
  assert.equal(sampleId('WB'), 'WB-001');
  assert.equal(sampleId(null), 'T-001');
  assert.equal(tagText('', 'WB'), '[WB-001 AC1.1]');
  assert.equal(tagText('WB-007', 'WB'), '[WB-007 AC1.1]');
  assert.equal(tagText('', null), '[T-001 AC1.1]');
  assert.equal(prefixError(''), '');
  assert.equal(prefixError('wb'), '');
  assert.match(prefixError('1AB'), /英文字母開頭/);
  assert.match(prefixError('ABCDEFGHIJKLM'), /英文字母開頭/);
});

// ── S4：SessionStart hook（issues-hint.cjs）有前綴時的下一號，必須和 suggestTicketId（taken 為空）一致 ──
test('AC4.2 hook 與 suggestTicketId 對同一組案例建議同一號', async () => {
  const { execFileSync } = await import('node:child_process');
  const { MARKETPLACE_ROOT } = await import('../core/plugins.js');
  const HOOK = path.join(MARKETPLACE_ROOT, 'handoff', 'claude', 'scripts', 'issues-hint.cjs');
  const hookNext = (dir) => execFileSync(process.execPath, [HOOK], { input: JSON.stringify({ cwd: dir }), env: { ...process.env, CLAUDE_PROJECT_DIR: '' }, encoding: 'utf8' }).match(/新開項目從 (\S+) 編起/)?.[1];
  const CASES = [
    { prefix: 'WB', specs: ['WB-002_x.md'], issues: '- [ ] WB-004 〔我〕〔執行〕甲\n- [ ] CC-1 〔我〕〔執行〕乙\n- [ ] CC-2 〔我〕〔執行〕丙\n' },
    { prefix: 'wb', specs: ['T-001_a.md', 'T-007_b.md'], issues: '- [ ] CC-1 〔我〕〔執行〕甲\n' },
    { prefix: 'WB', specs: ['WB-1234_x.md'], issues: '- [x] WB-010 〔我〕〔執行〕甲\n' },
    { prefix: 'WB', specs: [], issues: '- [ ] wb-007 〔我〕〔執行〕小寫也算\n- [ ] T-099 〔我〕〔執行〕別的前綴\n' },
    { prefix: 'AB12', specs: ['ab12-050_小寫檔名不算.md', 'AB12-003_x.md'], issues: '- [~] AB12-005 〔我〕〔執行〕甲\n' },
  ];
  for (const c of CASES) {
    const dir = proj(c);
    assert.equal(hookNext(dir), suggestTicketId(dir), JSON.stringify(c));
  }
  assert.deepEqual(CASES.map((c, i) => suggestTicketId(path.join(ROOT, `p${n - CASES.length + i + 1}`))), ['WB-005', 'WB-001', 'WB-1235', 'WB-008', 'AB12-006']);
});
