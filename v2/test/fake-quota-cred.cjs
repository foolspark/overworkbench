// 假的「讀 Claude Code 登入資料」指令（用量額度插件的測試與畫面自檢用，CC_QUOTA_CRED_BIN 指向這支；不碰真的 Keychain）。
// 模仿 `/usr/bin/security find-generic-password -w`：成功時 stdout 是憑證 JSON。狀態都放在 FAKE_QUOTA_DIR：
//   cred-calls.log  每次呼叫一行（測試用它數「讀了幾次憑證」）
//   cred.json       要印出的憑證；不在＝找不到項目（結束碼 44，與 security 相同）
//   cred-mode       空＝照 cred.json；denied＝使用者按拒絕（結束碼 51）；hang＝不結束（等逾時）
const fs = require('fs');
const path = require('path');

const DIR = process.env.FAKE_QUOTA_DIR || __dirname;
const f = (n) => path.join(DIR, n);
const read = (n) => { try { return fs.readFileSync(f(n), 'utf8'); } catch { return null; } };
fs.appendFileSync(f('cred-calls.log'), ['read', ...process.argv.slice(2)].join(' ') + '\n');
const mode = (read('cred-mode') || '').trim();
if (mode === 'denied') { process.stderr.write('security: SecKeychainSearchCopyNext: User interaction is not allowed.\n'); process.exit(51); }
if (mode === 'hang') { setInterval(() => {}, 1000); return; }
const out = read('cred.json');
if (out === null) { process.stderr.write('security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n'); process.exit(44); }
process.stdout.write(out);
