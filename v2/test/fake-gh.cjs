#!/usr/bin/env node
// v2/test/fake-gh.cjs — 假 gh（自動修正的測試用，CC_GH_BIN 指到這支）。狀態在 FAKE_GH_DIR/state.json：
// { alerts: [main 的告警（含 state）], prAlerts: { 'refs/pull/N/head'（或 /merge）: [告警] }, prs: [{ number, state:'open'|'merged', headRefName, body, url }],
//   threads: { PR 編號: [GraphQL reviewThreads 的節點] }, replies: [], defaultBranch, owner, name }；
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
const fields = () => Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === '-f' || args[i - 1] === '-F' ? [a.split(/=(.*)/s).slice(0, 2)] : [])));
const out = (x) => process.stdout.write(typeof x === 'string' ? x : JSON.stringify(x));
const die = (m) => { process.stderr.write(m); process.exit(1); };

if (args[0] === 'api' && args[1] === 'graphql') {
  const f = fields();
  if (f.query.includes('resolveReviewThread')) {
    const t = Object.values(st.threads || {}).flat().find((x) => x.id === f.id);
    if (!t) die('thread not found');
    t.isResolved = true; save();
    out({ data: { resolveReviewThread: { thread: { isResolved: true } } } });
  } else out({ data: { repository: { pullRequest: { reviewThreads: { nodes: (st.threads || {})[f.n] || [] } } } } });
} else if (args[0] === 'api' && args.includes('--paginate')) {
  const url = args.find((a) => a.includes('code-scanning/alerts'));
  const ref = new URLSearchParams(url.split('?')[1]).get('ref');
  const list = ref ? (st.prAlerts || {})[ref] || [] : st.alerts;
  for (const a of list.filter((x) => x.state === 'open')) out(JSON.stringify(a) + '\n');
} else if (args[0] === 'api' && val('-X') === 'PATCH') {
  const n = Number(args.find((a) => a.includes('code-scanning/alerts/')).split('/').pop());
  const a = st.alerts.find((x) => x.number === n);
  if (!a) die('HTTP 404');
  const f = fields();
  Object.assign(a, { state: f.state, dismissed_reason: f.dismissed_reason, dismissed_comment: f.dismissed_comment });
  save(); out(a);
} else if (args[0] === 'api' && val('-X') === 'POST' && args.some((a) => a.endsWith('/replies'))) {
  const p = args.find((a) => a.endsWith('/replies')).split('/');
  (st.replies ||= []).push({ pr: Number(p[4]), commentId: Number(p[6]), body: fields().body });
  save(); out({});
} else if (args[0] === 'pr' && args[1] === 'list') {
  out(st.prs.filter((p) => p.state === val('--state')).map((p) => ({ ...p, isCrossRepository: !!p.fork })));
} else if (args[0] === 'pr' && args[1] === 'view') {
  const p = st.prs.find((x) => x.number === Number(args[2]));
  if (!p) die('no pr');
  out({ ...p, state: p.state.toUpperCase(), baseRefName: p.base || 'main', isCrossRepository: !!p.fork });
} else if (args[0] === 'pr' && args[1] === 'edit') {
  const p = st.prs.find((x) => x.number === Number(args[2]));
  p.body = fs.readFileSync(val('--body-file'), 'utf8'); save(); out('');
} else if (args[0] === 'pr' && args[1] === 'create') {
  const number = 100 + st.prs.length;
  const url = `fake://pr/${number}`;
  st.prs.push({ number, state: 'open', headRefName: val('--head'), base: val('--base'), title: val('--title'), body: fs.readFileSync(val('--body-file'), 'utf8'), url });
  save(); out(url + '\n');
} else if (args[0] === 'repo' && args[1] === 'view') {
  if (val('--json') === 'owner,name') out({ owner: { login: st.owner || 'acme' }, name: st.name || 'app' });
  else out((st.defaultBranch || 'main') + '\n');
} else die(`fake-gh：不認得 ${args.join(' ')}`);
