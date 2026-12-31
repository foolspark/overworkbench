#!/usr/bin/env node
// v2/test/fake-gh.cjs — 假 gh（CodeQL 自動修正的測試用，CC_GH_BIN 指到這支）。狀態在 FAKE_GH_DIR/state.json：
// { alerts: [告警物件（含 state）], prs: [{ number, state:'open'|'merged', headRefName, body, url }], defaultBranch }；
// 每次呼叫的參數附加到 FAKE_GH_DIR/calls.jsonl。只認 codeql.js 會用到的子指令，其他一律結束碼 1。
const fs = require('node:fs');
const path = require('node:path');

const dir = process.env.FAKE_GH_DIR;
const file = path.join(dir, 'state.json');
const st = JSON.parse(fs.readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify(args) + '\n');
const save = () => fs.writeFileSync(file, JSON.stringify(st, null, 2));
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const fields = () => Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === '-f' ? [a.split(/=(.*)/s).slice(0, 2)] : [])));

if (args[0] === 'api' && args.includes('--paginate')) {
  for (const a of st.alerts.filter((x) => x.state === 'open')) process.stdout.write(JSON.stringify(a) + '\n');
} else if (args[0] === 'api' && val('-X') === 'PATCH') {
  const n = Number(args.find((a) => a.includes('code-scanning/alerts/')).split('/').pop());
  const a = st.alerts.find((x) => x.number === n);
  if (!a) { process.stderr.write('HTTP 404'); process.exit(1); }
  const f = fields();
  Object.assign(a, { state: f.state, dismissed_reason: f.dismissed_reason, dismissed_comment: f.dismissed_comment });
  save();
  process.stdout.write(JSON.stringify(a));
} else if (args[0] === 'pr' && args[1] === 'list') {
  process.stdout.write(JSON.stringify(st.prs.filter((p) => p.state === val('--state'))));
} else if (args[0] === 'pr' && args[1] === 'create') {
  const number = 100 + st.prs.length;
  const url = `fake://pr/${number}`;
  st.prs.push({ number, state: 'open', headRefName: val('--head'), base: val('--base'), title: val('--title'), body: fs.readFileSync(val('--body-file'), 'utf8'), url });
  save();
  process.stdout.write(url + '\n');
} else if (args[0] === 'repo' && args[1] === 'view') {
  process.stdout.write((st.defaultBranch || 'main') + '\n');
} else { process.stderr.write(`fake-gh：不認得 ${args.join(' ')}`); process.exit(1); }
