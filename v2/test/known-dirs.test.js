// T-008 AC3.6：釘選的專案（spec prefs 的 pinnedProjects）也在已知專案白名單（knownDirsOf）內，recentProjects 照舊在（B10）
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-known-'));
process.env.CC_HOME = HOME; // SPEC_DIR 在 issues.js 載入時就算好（issues.js:12），一定要在 import 之前設
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
after(() => { try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* Windows 偶爾還鎖著 */ } });

test('AC3.6 釘選的專案仍在已知專案白名單內', async () => {
  const P = path.join(HOME, 'work', 'pinned'), A = path.join(HOME, 'work', 'recent');
  fs.mkdirSync(path.join(HOME, 'cc-client', 'spec'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'cc-client', 'spec', 'prefs.json'), JSON.stringify({ pinnedProjects: [P], recentProjects: [A] }));
  const { knownDirsOf } = await import('../server/routes/known-dirs.js');
  const map = await knownDirsOf({ convs: async () => [], terms: { list: () => [] } }).knownDirs();
  assert.ok(map.has(path.resolve(P).toLowerCase()), '釘選的專案');
  assert.ok(map.has(path.resolve(A).toLowerCase()), 'B10：recentProjects 照舊');
});
