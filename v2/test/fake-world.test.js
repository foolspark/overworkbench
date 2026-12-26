// T-013 R3／AC3.5：會起 server（start(...)）的測試只碰假的外部世界——拋棄式 CC_HOME、不跑首次偵測（CC_NO_FIRST_RUN）、
// 不去 fetch 真 repo（CC_NO_UPDATE_CHECK，或 CC_APP_ROOT 指向測試自己建的拋棄式 repo：update-schedule 要讓排程真的跑）。
// 也是新 CLAUDE.md「測試只碰假的外部世界」那條安全底線的守門測試。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SET = (k) => new RegExp(`process\\.env\\.${k}\\s*=(?!=)|\\b${k}\\s*:`); // 直接設，或子行程 env 物件裡的 CC_X: …
const SERVER_REF = /server\/index\.js/;

/** 這份原始碼會不會起 server：提到 server/index.js，而且有不帶物件前綴的 start({ 呼叫（tm.start(…) 這類方法呼叫不算；子行程裡起的也算） */
export const startsServer = (src) => SERVER_REF.test(src) && /(?<![.\w])start\(\s*\{/.test(src);
/** 會起 server 的測試原始碼缺了哪些假外部世界的設定（回缺的名稱陣列；不起 server 回 []） */
export function fakeWorldMissing(src) {
  if (!startsServer(src)) return [];
  const miss = [];
  if (!SET('CC_HOME').test(src) || !/mkdtemp|tmpdir\(\)/.test(src)) miss.push('CC_HOME（拋棄式：mkdtemp／os.tmpdir()）');
  if (!SET('CC_NO_FIRST_RUN').test(src)) miss.push('CC_NO_FIRST_RUN');
  if (!SET('CC_NO_UPDATE_CHECK').test(src) && !SET('CC_APP_ROOT').test(src)) miss.push('CC_NO_UPDATE_CHECK');
  return miss;
}
export function fakeWorldErrors(files) {
  return files.flatMap(({ name, src }) => { const m = fakeWorldMissing(src); return m.length ? [`${name}：缺 ${m.join('、')}`] : []; });
}

// 經 bgjobs 跑假 agent（SP_CLAUDE_BIN）會走 authEnv → 憑證庫；沒有拋棄式 CC_HOME 就去讀真的系統憑證庫。
// 建 git commit 會跑使用者全域 hook（core.hooksPath）。這兩類測試的第一個 import 一定要是 './fake-env.js'
const FAKE_ENV_IMPORT = /^import '\.\/fake-env\.js';/;
/** 這份測試原始碼需不需要 fake-env.js：用假 agent，或建 git commit */
export const needsFakeEnv = (src) => /SP_CLAUDE_BIN/.test(src) || /['"]commit['"]|\bcommit -/.test(src);
export function fakeEnvErrors(files) {
  return files.flatMap(({ name, src }) => {
    if (!needsFakeEnv(src)) return [];
    const first = src.split('\n').find((l) => /^import\b/.test(l)) || '';
    return FAKE_ENV_IMPORT.test(first) ? [] : [`${name}：第一個 import 不是 './fake-env.js'`];
  });
}

test('AC3.5 會起 server 的測試只碰假的外部世界', () => {
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.test.js') && f !== path.basename(fileURLToPath(import.meta.url))).map((f) => ({ name: f, src: fs.readFileSync(path.join(DIR, f), 'utf8') }));
  const servers = files.filter((f) => startsServer(f.src));
  assert.ok(servers.length >= 40, `掃到會起 server 的測試：${servers.length} 支`);
  for (const f of ['api.test.js', 'remote.test.js', 'first-run.test.js', 'update-schedule.test.js']) assert.ok(servers.some((x) => x.name === f), `${f} 被認成會起 server`);
  assert.ok(!servers.some((x) => x.name === 'quitguard.test.js'), 'quitguard 只讀 index.js 原始碼、沒有起 server');
  assert.deepEqual(fakeWorldErrors(servers), [], '每支都設了拋棄式 CC_HOME、CC_NO_FIRST_RUN、CC_NO_UPDATE_CHECK');
  // 檢查函式本身：呼叫 start( 但沒設 CC_NO_UPDATE_CHECK 的假原始碼要被點名
  const fake = [
    "import os from 'node:os'; import fs from 'node:fs';",
    "process.env.CC_HOME = fs.mkdtempSync(os.tmpdir() + '/x');",
    "process.env.CC_NO_FIRST_RUN = '1';",
    "const { start } = await import('../server/index.js');",
    'const srv = await start({ port: 0 });',
  ].join('\n');
  const errs = fakeWorldErrors([{ name: 'fake.test.js', src: fake }]);
  assert.equal(errs.length, 1);
  assert.match(errs[0], /fake\.test\.js：缺 CC_NO_UPDATE_CHECK$/);
});

test('用假 agent 或建 git commit 的測試先載入 fake-env.js（不讀真憑證庫、不跑全域 git hook）', () => {
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.test.js') && f !== path.basename(fileURLToPath(import.meta.url))).map((f) => ({ name: f, src: fs.readFileSync(path.join(DIR, f), 'utf8') }));
  // 測試 import 的共用輔助檔（例如 spec-pipeline-setup.js）用假 agent 或建 commit 時，import 它的測試也算需要，輔助檔自己也要先載入 fake-env；
  // 每次跑 git 都自己帶 core.hooksPath 的輔助檔（public-gate-clone.js）不碰全域 hook，不算
  const helpers = fs.readdirSync(DIR).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js') && f !== 'fake-env.js')
    .filter((h) => files.some((f) => f.src.includes(`from './${h}'`))).map((f) => ({ name: f, src: fs.readFileSync(path.join(DIR, f), 'utf8') }))
    .filter((h) => needsFakeEnv(h.src) && !/core\.hooksPath=/.test(h.src));
  assert.deepEqual(fakeEnvErrors(helpers), [], '被測試 import 的輔助檔也要先載入 fake-env');
  const viaHelper = files.filter((f) => helpers.some((h) => f.src.includes(`from './${h.name}'`)));
  assert.ok(helpers.some((h) => h.name === 'spec-pipeline-setup.js'), 'spec-pipeline-setup.js 被認成需要 fake-env 的輔助檔');
  for (const f of ['spec-pipeline-adjust.test.js', 'spec-pipeline-adjust2.test.js']) assert.ok(viaHelper.some((x) => x.name === f), `${f} 經輔助檔被認成需要 fake-env`);
  assert.deepEqual(fakeEnvErrors(viaHelper.map((f) => ({ ...f, src: `${f.src}\nSP_CLAUDE_BIN` }))), [], 'import 輔助檔的測試也要先載入 fake-env');
  const need = files.filter((f) => needsFakeEnv(f.src));
  assert.ok(need.length >= 25, `掃到需要 fake-env 的測試：${need.length} 支`);
  for (const f of ['spec-flow.test.js', 'spec-pipeline.test.js', 'git.test.js', 'bg-runner.test.js']) assert.ok([...need, ...viaHelper].some((x) => x.name === f), `${f} 被認成需要 fake-env`);
  assert.deepEqual(fakeEnvErrors(need), []);
  // 檢查函式本身：有 SP_CLAUDE_BIN 但 fake-env 不是第一個 import、或建 commit 卻沒 import，都要被點名
  const late = ["import fs from 'node:fs';", "import './fake-env.js';", "process.env.SP_CLAUDE_BIN = 'x';"].join('\n');
  const none = ["import fs from 'node:fs';", "git(dir, 'commit', '-qm', 'init');"].join('\n');
  const ok = ['// 說明', "import './fake-env.js'; // 第一個載入", "import fs from 'node:fs';", "process.env.SP_CLAUDE_BIN = 'x';"].join('\n');
  assert.deepEqual(fakeEnvErrors([{ name: 'late.test.js', src: late }, { name: 'none.test.js', src: none }, { name: 'ok.test.js', src: ok }]),
    ["late.test.js：第一個 import 不是 './fake-env.js'", "none.test.js：第一個 import 不是 './fake-env.js'"]);
});

test('載入 fake-env.js 後，同行程起的 server 閒置連線 60 秒才關（同步 git 卡住 event loop 也不會 fetch failed，CC-138）', async () => {
  await import('./fake-env.js');
  const http = (await import('node:http')).default;
  const s = http.createServer(() => {});
  assert.equal(s.keepAliveTimeout, 60_000);
});
