// v2/test/fake-env.js — 測試的假外部世界（安全底線第 6 條）：要在測試檔第一行 import，其他模組載入前就生效。
// - CC_HOME：沒設就給一個拋棄式資料夾 → 憑證庫 fail-closed，經 bgjobs 跑假 agent 時不會開 powershell 讀真的 Windows 認證管理員
//   （測試自己後面再設 CC_HOME 或 CC_KEYSTORE_BIN 照樣覆蓋）
// - git：用 GIT_CONFIG_COUNT 把 core.hooksPath 指到空資料夾，測試與產品程式碼開的 git 都不跑使用者全域 hook
//   （全域 hooksPath 下每次 commit 約多 1.3 秒，hook 內容也會讓結果依機器而變）
// 守門：fake-world.test.js（有用假 agent 或 git commit 的測試要 import 這支）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-fake-env-'));
if (!process.env.CC_HOME) { process.env.CC_HOME = path.join(root, 'home'); fs.mkdirSync(process.env.CC_HOME); }
const hooks = path.join(root, 'no-hooks');
fs.mkdirSync(hooks);
const n = Number(process.env.GIT_CONFIG_COUNT) || 0;
process.env[`GIT_CONFIG_KEY_${n}`] = 'core.hooksPath';
process.env[`GIT_CONFIG_VALUE_${n}`] = hooks;
process.env.GIT_CONFIG_COUNT = String(n + 1);
process.on('exit', () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* 拋棄式，刪不掉留給系統清 */ } });
