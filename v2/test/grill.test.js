// 一次問完：題目 JSON 正規化、推薦答案對選項、作答紀錄（拋棄式 CC_HOME）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CC_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-grill-'));
const grill = await import('../core/grill.js');
const TERM = '11111111-2222-3333-4444-555555555555';

test('normalize：補題號、推薦答案只寫代號也對得到選項、格式錯就丟錯', () => {
  const a = grill.normalize({ topic: '面板', questions: [
    { title: '形式', options: ['A 只做面板', 'B 只用 AskUserQuestion'], rec: 'A', why: '題目多' },
    { id: 'Q1', body: '開放題', options: [], rec: '我覺得放 docs' },
  ] });
  assert.equal(a.round, 1);
  assert.deepEqual(a.questions.map((q) => q.id), ['Q1', 'Q2'], '重複題號改成序號');
  assert.equal(a.questions[0].rec, 'A 只做面板');
  assert.equal(a.questions[0].recOpt, true);
  assert.equal(a.questions[1].recOpt, false);
  assert.equal(a.questions[1].title, '開放題');
  assert.throws(() => grill.normalize({ questions: [] }));
  assert.throws(() => grill.normalize({ questions: [{ options: ['A'] }] }));
});

test('read／finish：寫紀錄（同主題接在同一份）、移除題目檔；非終端 id 一律不讀', async () => {
  fs.mkdirSync(grill.ASK_DIR, { recursive: true });
  const put = (round) => fs.writeFileSync(grill.askFile(TERM), '\uFEFF' + JSON.stringify({ topic: '答案回流', round, questions: [
    { id: `Q${round}1`, title: '要存檔嗎', options: ['A 存', 'B 不存'], rec: 'A 存', why: '整理 spec 用' },
    { id: `Q${round}2`, title: '放哪裡', options: ['A 專案', 'B cc-client'] },
  ] }));
  put(1);
  const a = await grill.read(TERM);
  assert.equal(a.questions.length, 2);
  assert.match(path.basename(a.record), /^\d{4}-\d{2}-\d{2}_答案回流\.md$/);
  assert.equal(await grill.read('../x'), null);

  const r = await grill.finish(TERM, { Q11: { v: 'A 存', how: 'rec' } }, { cwd: 'C:\\proj' });
  assert.equal(fs.existsSync(grill.askFile(TERM)), false, '答完移除題目檔');
  put(2);
  await grill.finish(TERM, { Q21: { v: '看情況', how: 'own' }, Q22: { v: '', how: 'skip' } });
  const md = fs.readFileSync(r.record, 'utf8');
  assert.equal(md.match(/^# 一次問完：答案回流/gm).length, 1, '標頭只寫一次');
  assert.match(md, /工作目錄：C:\\proj/);
  assert.match(md, /## 第 1 輪[\s\S]*\*\*回答：A 存\*\*（採推薦）/);
  assert.match(md, /### Q12 放哪裡\n\n- 選項：A 專案／B cc-client\n- \*\*回答：（略過，先不決定）\*\*/, '沒作答＝略過');
  assert.match(md, /## 第 2 輪[\s\S]*\*\*回答：看情況\*\*（自己寫）/);
  await assert.rejects(grill.finish(TERM, {}), /找不到/);
});

test('read：JSON 壞掉回報錯誤而不是丟例外；clearStale 清掉舊題目檔', async () => {
  fs.writeFileSync(grill.askFile(TERM), '{ 壞掉');
  const a = await grill.read(TERM);
  assert.ok(a.error);
  await grill.clearStale();
  assert.equal(fs.existsSync(grill.askFile(TERM)), false);
});
