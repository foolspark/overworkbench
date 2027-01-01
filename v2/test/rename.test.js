// node --test v2/test/rename.test.js — T-007 S9（R13、D1、D18、D19）：三個插件只改顯示名稱「需求簡報」「需求問答」「需求規格」；
// id、資料夾、設定鍵、spec 的步驟名稱「一次問完」與提示詞標記都不動。
import * as WS from './web-src.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const V2 = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(V2, p), 'utf8').replace(/\r\n/g, '\n');
const NEW = { vibe: '需求簡報', grill: '需求問答', spec: '需求規格' };

// AC13.1 的範圍：三個 plugin.json、頂列按鈕、app.js 的選單與 Ctrl+K、三個畫面、背景工作標籤、對話版面板標題、spec 變更紀錄的「初版（」
const SCOPE = ['../features/vibe/plugin.json', '../features/grill/plugin.json', '../features/spec/plugin.json', 'web/index.html', 'web/js/app.js',
  'web/js/ui/vibe.js', 'web/js/ui/grillrun.js', 'web/js/ui/spec.js', 'web/js/agents-map.js', 'web/js/ui/grill.js', 'web/js/action-registry-map.js',
  'web/js/ui/spec/flow-format.js', 'web/js/ui/spec/report-html.js', 'web/js/ui/spec/toolchain-note.js', 'web/js/req-map.js'];
// 「一次問完」還是 spec 第 3 步的名稱（D2、D19），這些用法不算插件名稱
// T-015：第 3 步又叫回「一次問完」（教學報告個人版流程的名稱），多了這些步驟名稱的用法
const STEP_USES = [/→ 一次問完 →/, /回到一次問完/, /（要轉給別人時，複製這則：一次問完、附預設）/, /一次問完；其他題套預設/, /見下一步「一次問完」/, /每輪把現在就能決定的題目一次問完/,
  /→ 一次問完：依答案追問/, /→ 一次問完（依答案追問到沒有問題）→/, /'一次問完時，只在/, /一次問完每一輪有題就停/, /一次問完最多追問幾輪/, /一次問完追問輪數上限/, /一次問完\$\{r\.askLimitHit/, /一次問完的每一輪照 qids/,
  // T-042：「需求」選單副標（req-map.js）說明問答釐清是一次問完的面板版、完整規格流程含一次問完這一步（D10）
  /一次問完（面板版）：/, /掃描程式碼、含一次問完、/];

test('AC13.1 顯示名稱改成新名稱', () => {
  for (const f of SCOPE) {
    const lines = read(f).split('\n');
    for (const [i, l] of lines.entries()) {
      assert.ok(!/Vibe code/.test(l), `${f}:${i + 1} 還有「Vibe code」：${l.trim().slice(0, 80)}`);
      assert.ok(!/需求 → Spec/.test(l), `${f}:${i + 1} 還有「需求 → Spec」：${l.trim().slice(0, 80)}`);
      if (/一次問完/.test(l)) assert.ok(STEP_USES.some((re) => re.test(l)), `${f}:${i + 1} 把「一次問完」當插件名稱：${l.trim().slice(0, 80)}`);
    }
  }
  for (const [id, name] of Object.entries(NEW)) assert.equal(JSON.parse(read(`../features/${id}/plugin.json`)).name, name);
  const html = read('web/index.html');
  // 依據 T-042（S4）：頂列三顆（id="vibe|grill|spec-btn"）收成一顆 #req-btn「需求」，title 與 aria-label 一致；三個新名稱改在選單與 Ctrl+K 出現
  for (const id of Object.keys(NEW)) assert.ok(!html.includes(`id="${id}-btn"`), `頂列不再有 ${id}-btn`);
  assert.match(html, /id="req-btn"[^>]*title="(需求[^"]*)" aria-label="\1"/);
  // T-038 S15：Ctrl+K 的插件指令改由 action-registry-map.js 的 PLUGIN_COMMANDS 產生，名稱字面值搬到那支
  const cmds = read('web/js/action-registry-map.js');
  for (const name of Object.values(NEW)) assert.ok(cmds.includes(`name: '${name}（`), `Ctrl+K 有 ${name}`);
  assert.match(read('web/js/agents-map.js'), /vibe: '需求簡報'.*spec: '需求規格', grill: '需求問答'/);
  assert.match(read('web/js/ui/grill.js'), /title: `需求問答：\$\{a\.topic\}/, '對話版面板標題（D19）');
  assert.match(read('web/js/ui/vibe.js'), /title: '需求簡報'/);
  assert.match(read('web/js/ui/grillrun.js'), /title: '需求問答'/);
  assert.match(WS.js('js/ui/spec.js'), /title: '需求規格'/);
  assert.match(read('core/spec/flow/render.js'), /初版（需求規格；模式：/);
  assert.ok(!read('core/spec/flow/render.js').includes('初版（需求 → Spec'));
});

test('AC13.2 步驟名與 id 不跟著改', async () => {
  const { STEPS } = await import('../core/spec/flow/pipeline.js');
  // spec 的第 3 步曾改名「初步確認」（T-010 加草案提問時）；T-015 改回個人版流程後又叫「一次問完」（所有要人決定的事都在這一步問完）；id 一直不變
  assert.equal(STEPS.find((s) => s.id === 'ask').label, '一次問完');
  const spec = WS.js('js/ui/spec.js');
  assert.ok(spec.includes('分類 → 詳細掃描（只讀現在的程式碼與歷史）→ 一次問完（依答案追問到沒有問題）→ 草案與審查'), 'spec.js 的流程說明');
  assert.ok(spec.includes('送出調整 → 回到一次問完'));
  const { buildPrompt, buildBriefPrompt } = await import('../../features/grill/lib/grill-run.js');
  const run = { topic: 't', project: '', rounds: [] };
  assert.ok(buildPrompt(run).startsWith('［一次問完］') && buildBriefPrompt(run).startsWith('［一次問完］'), '提示詞標記［一次問完］');
  const P = await import('../core/spec/flow/prompts.js');
  assert.ok(P.classifyPrompt({ input: { raw: 'x' }, steps: {} }, {}).startsWith('［步驟 1／'), '［步驟 N／］');
  for (const id of Object.keys(NEW)) assert.equal(JSON.parse(read(`../features/${id}/plugin.json`)).id, id, `插件 id ${id}`);
  assert.equal(JSON.parse(read('../features/grill/plugin.json')).claude?.plugin ?? JSON.parse(read('../features/grill/plugin.json')).plugin ?? 'cc-grill', 'cc-grill');
  assert.match(read('../features/grill/plugin.json'), /cc-grill/);
  assert.match(read('../features/spec/server/spec.js'), /export const SPEC_DIR = path\.join\(DATA_DIR, 'spec'\);/);
  assert.match(read('../features/grill/server/grill.js'), /export const GRILL_DIR = path\.join\(DATA_DIR, 'grill'\);/);
  const { BG_JOBS } = await import('../core/bgjobs.js');
  for (const id of Object.keys(NEW)) assert.ok(BG_JOBS[id], `背景工作 id ${id}`);
  const app = read('web/js/app.js');
  // T-011：bgPlugOn 改成 plug.bg('<包 id>.<入口 id>')；依據 T-042（S4）：頂列入口的閘控 key 搬到 req-map.js 的 GATES（app.js 以 plug.bg 傳入），兩處合看
  const reqGates = read('web/js/req-map.js');
  assert.ok(app.includes('reqVisible(plug.bg, ') && app.includes('reqItems(plug.bg, '), 'app.js 以 plug.bg 交給 req-map');
  for (const id of Object.keys(NEW)) assert.ok(app.includes(`plug.bg('${id}.`) || reqGates.includes(`'${id}.${id}-btn'`), `settings.plugins 的鍵 ${id}`);
});

test('AC13.3 未啟用訊息用新名稱', () => {
  assert.ok(read('web/js/ui/grillrun.js').includes("if (!r.ok) throw new Error(r.off ? '「需求問答」插件沒有啟用' : r.error || '失敗');"));
  assert.ok(WS.js('js/ui/spec.js').includes("const err = new Error(r.off ? '「需求規格」插件沒有啟用' : r.error || '失敗');"));
});
