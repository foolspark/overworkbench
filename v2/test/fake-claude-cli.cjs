#!/usr/bin/env node
// 假的 claude 非互動子指令（CC_CLAUDE_BIN 指過來）：測設定頁背後的查詢（plugin list、auth status、模型清單）卡住時的行為。
// FAKE_CLI_LOG=<檔案>：每次啟動記一行 {"pid","args"}（衍生的子行程記 {"pid","child":true}），測試靠它數「同一時間跑了幾份」。
// FAKE_CLI_MODE=hang（預設）：永遠不回、一直活著（SIGTERM 也不理，只有 SIGKILL 收得掉）；
//               reply：照真 claude 的形狀回（plugin list --json、auth status --json／--text、stream-json initialize 的模型清單）。
// FAKE_CLI_CHILD=1（hang）：再衍生一個同樣不結束的子行程，驗「整組終止」連孫行程一起收掉。
const fs = require('node:fs');
const args = process.argv.slice(2);
const log = (o) => { if (process.env.FAKE_CLI_LOG) fs.appendFileSync(process.env.FAKE_CLI_LOG, JSON.stringify(o) + '\n'); };

if (args[0] === '--fake-child') {
  log({ pid: process.pid, child: true });
  process.on('SIGTERM', () => {});
  setInterval(() => {}, 1 << 30);
} else {
  log({ pid: process.pid, args });
  const has = (...xs) => xs.every((x) => args.includes(x));
  if ((process.env.FAKE_CLI_MODE || 'hang') === 'hang') {
    if (process.env.FAKE_CLI_CHILD) require('node:child_process').spawn(process.execPath, [__filename, '--fake-child'], { stdio: ['ignore', 'inherit', 'inherit'] }); // 握著 stdout／stderr：只殺 claude 本身時 close 不會來
    process.on('SIGTERM', () => {});
    process.stdin.resume();
    setInterval(() => {}, 1 << 30);
  } else if (has('plugin', 'list')) {
    process.stdout.write(JSON.stringify([{ id: 'demo@example-market', version: '1.2.3', scope: 'user', enabled: true }]) + '\n');
  } else if (has('auth', 'status', '--json')) {
    process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' }) + '\n');
  } else if (has('auth', 'status', '--text')) {
    process.stdout.write('Login method: Claude Max account\nOrganization: Example Org\nEmail: user@example.com\n');
  } else if (has('-p', '--input-format', 'stream-json')) {
    let buf = '';
    process.stdin.on('data', (d) => {
      buf += d;
      if (!buf.includes('\n')) return;
      const req = JSON.parse(buf.split('\n')[0]);
      process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: req.request_id,
        response: { models: [{ value: 'default', resolvedModel: 'fake-model-1', displayName: 'Default', description: '假模型' }] } } }) + '\n');
      setInterval(() => {}, 1 << 30); // 真 claude 回完不會自己結束，等呼叫端收掉
    });
  } else process.exit(1);
}
