// node --test v2/test/t040-docs-sync.test.js — T-040 S5：module.json 的 index.html 行號、docs/AI 路徑與拆檔登記（AC10.1、AC10.2）。純讀檔，不起 server。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as WS from './web-src.js';
import { REPO, loadDecls, renderFeatures, FEATURES_MD, evidenceErrors } from '../../tools/features.mjs';

const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8').replace(/\r\n/g, '\n');

// 回傳 [{decl, what, at, line, id?}]：每個指向 index.html:N 的證據
const htmlAts = (decls) => decls.flatMap((d) => (d.entry || []).map((e) => ({ d, e })).filter(({ e }) => /^v2\/web\/index\.html:\d+$/.test(e.at || '')));
// 從 what 抽 id：頂列 fb-btn、#convlist、(#inspector)、pc-btn
const idOf = (what) => {
  const m = what.match(/#([\w-]+)/) || what.match(/\b([a-z]+(?:-[a-z]+)*-btn|convlist|inspector)\b/);
  return m && m[1];
};

test('AC10.1 module.json 的 index.html 行號與文件路徑同步', () => {
  const decls = loadDecls();
  const html = read('v2/web/index.html').split('\n');
  const ats = htmlAts(decls);
  // 9 → 8：依據 T-040 S9（GAP-4），feedback 入口從頂列 #fb-btn 改指設定 → 關於，不再指 index.html
  assert.ok(ats.length >= 8, '至少 8 個 index.html 入口，避免空集合假綠燈');
  for (const { d, e } of ats) {
    const n = Number(e.at.split(':')[1]);
    const id = idOf(e.what);
    assert.ok(id, `${d.id}：${e.what} 抽不出 id`);
    assert.ok((html[n - 1] || '').includes(`id="${id}"`), `${d.id}：${e.at} 第 ${n} 行應含 id="${id}"`);
  }
  // 檢查點（邊界）：motion 入口指到實際放 tokens 的 style.css，且檔裡真有 :root 的 --motion-fast
  const motion = decls.find((d) => d.id === 'motion');
  assert.ok(motion.entry.some((e) => e.at === 'v2/web/style.css'));
  assert.match(WS.css(),/--motion-fast\s*:/);
  // 失敗檢查點：行號差 1 時偵測得到
  const bad = ats[0];
  const n = Number(bad.e.at.split(':')[1]) + 1;
  assert.ok(!(html[n - 1] || '').includes(`id="${idOf(bad.e.what)}"`), '差 1 行的假行號會被抓到');
  // docs/AI 手寫文件的 v2/web 路徑都存在（features.md 由工具產生，不在此列）
  const docs = fs.readdirSync(path.join(REPO, 'docs/AI')).filter((f) => f.endsWith('.md') && f !== 'features.md');
  const missing = [];
  for (const f of docs) {
    for (const m of read(`docs/AI/${f}`).matchAll(/v2\/web\/[A-Za-z0-9_./-]*[A-Za-z0-9_]/g)) {
      const p = m[0].replace(/\/$/, '');
      if (!fs.existsSync(path.join(REPO, p))) missing.push(`${f}：${p}`);
    }
  }
  assert.deepEqual([...new Set(missing)], [], 'docs/AI 引用的 v2/web 路徑都存在');
  // 拆檔位置：描述門面加子資料夾
  const need = { 'docs/AI/INDEX.md': ['css/', 'tabs/', 'ui/spec/'], 'docs/AI/mobile.md': ['css/mobile.css'], 'docs/AI/termshare.md': ['tabs/'], 'docs/AI/terminal.md': ['tabs/'], 'docs/AI/motion.md': ['v2/web/style.css'] };
  for (const [p, ks] of Object.entries(need)) for (const k of ks) assert.ok(read(p).includes(k), `${p} 提到 ${k}`);
  // electron 註解指向拆檔後的位置說明
  for (const p of ['electron/main.js', 'electron/preload.cjs']) {
    const t = read(p);
    assert.ok(/style\.css（?門面|style\.css 與 css\/|css\/\*/.test(t), `${p} 的 style.css 註解標明門面與 css/ 子檔`);
  }
  // features.md 與工具輸出逐字相同、證據路徑都存在
  assert.equal(read(FEATURES_MD), renderFeatures(decls));
  assert.deepEqual(evidenceErrors(decls), []);
});

test('AC10.2 拆出的子檔都登記在模組宣告', () => {
  const decls = loadDecls();
  const files = new Set(decls.flatMap((d) => d.files || []));
  for (const dir of ['v2/web/css', 'v2/web/js/tabs', 'v2/web/js/ui/spec']) {
    const abs = path.join(REPO, dir);
    assert.ok(fs.existsSync(abs), `${dir} 存在`);
    const list = fs.readdirSync(abs).filter((f) => fs.statSync(path.join(abs, f)).isFile());
    assert.ok(list.length > 0, `${dir} 非空`);
    const un = list.map((f) => `${dir}/${f}`).filter((p) => !files.has(p));
    assert.deepEqual(un, [], `${dir} 的子檔都登記在某個 module.json 的 files`);
  }
});
