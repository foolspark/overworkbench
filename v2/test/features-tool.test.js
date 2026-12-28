// T-036 S2 AC10.2：tools/features.mjs 的 trustMs 同步找不到行時要報錯，不再靜默略過；出錯時宣告檔不被改寫。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { syncMountLines, trustMsLines } from '../../tools/features.mjs';

const TOOL = fileURLToPath(new URL('../../tools/features.mjs', import.meta.url));
const INV = '對話快照的信任時間：沒有監看 1500ms、有監看 10000ms，由 storeWatch.sync() 切換（v2/server/watchhub.js:2、v2/server/watchhub.js:3；預設值 v2/core/convindex.js:4）';
const decl = JSON.stringify({ id: 'conversations', purpose: 'x', entry: [], data: [], external: [], files: [], tests: [], docs: [], invariants: [INV], mergeCandidates: [] }, null, 2);

function fixture(hub) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-features-tool-'));
  fs.mkdirSync(path.join(root, 'v2/plugins'), { recursive: true });
  fs.mkdirSync(path.join(root, 'v2/modules'), { recursive: true });
  fs.mkdirSync(path.join(root, 'v2/server'), { recursive: true });
  fs.writeFileSync(path.join(root, 'v2/modules/conversations.module.json'), decl);
  fs.writeFileSync(path.join(root, 'v2/server/watchhub.js'), hub);
  return root;
}

test('AC10.2 找不到 trustMs 行時 features.mjs 報錯，不再靜默略過', () => {
  const root = fixture('// 沒有任何切換行\nexport const x = 1;\n');
  try {
    const before = fs.readFileSync(path.join(root, 'v2/modules/conversations.module.json'), 'utf8');
    const r = spawnSync(process.execPath, [TOOL, '--sync-lines', '--root', root], { encoding: 'utf8' });
    assert.notEqual(r.status, 0, '非 0 結束碼');
    assert.match(r.stderr, /trustMs/);
    assert.match(r.stderr, /v2\/server\/watchhub\.js/);
    assert.equal(fs.readFileSync(path.join(root, 'v2/modules/conversations.module.json'), 'utf8'), before, '宣告檔沒被改寫');
    assert.throws(() => syncMountLines(root), /trustMs.*watchhub\.js/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('trustMs 有行時照實際行號改寫宣告（不寫死檔名與數量）', () => {
  const root = fixture('a\nindex.trustMs = 1;\n// index.trustMs = 註解不算\nb\n  index.trustMs = 2;\n');
  try {
    assert.deepEqual(trustMsLines(root), ['v2/server/watchhub.js:2', 'v2/server/watchhub.js:5']);
    assert.equal(syncMountLines(root), 1);
    assert.match(fs.readFileSync(path.join(root, 'v2/modules/conversations.module.json'), 'utf8'), /watchhub\.js:2、v2\/server\/watchhub\.js:5；預設值/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
