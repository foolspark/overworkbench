// T-013 R1／R2：功能清單＝模組宣告（features/<id>/module.json、v2/modules/*.module.json）。
// 守門：插件、路由、核心功能都有宣告；宣告欄位完整、證據路徑存在；docs/AI/features.md 與宣告同步（node tools/features.mjs 重產）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  REPO, KEYS, LABELS, loadDecls, builtinPlugins, serverMounts, coverageErrors, declErrors, evidenceErrors, renderFeatures, syncError, FEATURES_MD, testErrors, trustMsLines,
} from '../../tools/features.mjs';
import { readManifests, lockErrors, manifestHash, LOCK_FILE } from './plugin-lock.js';

const decls = loadDecls();
const byId = (id) => decls.find((d) => d.id === id);
const md = () => fs.readFileSync(path.join(REPO, FEATURES_MD), 'utf8').replace(/\r\n/g, '\n');
const PLUGIN_MOUNTS = { mountKnowledge: 'knowledge', mountIssues: 'handoff', mountHandoffFull: 'handoff', mountNotes: 'notes', mountFeedback: 'feedback', mountSpec: 'spec', mountGrill: 'grill', mountRemote: 'remote', mountQuota: 'quota' };
const CORE_MOUNTS = ['mountConversations', 'mountMisc', 'mountAccount', 'mountGit', 'mountView', 'mountPlugins', 'mountUpdate', 'mountAgents'];
const CORE6 = ['terminal', 'pty', 'agents', 'windows', 'mobile', 'packs'];
const mountsOf = (d) => (Array.isArray(d.entry) ? d.entry : []).filter((e) => e && e.mount).map((e) => e.mount);

test('AC1.1 功能清單涵蓋全部內建插件、路由群組與核心功能', () => {
  const plugins = builtinPlugins();
  assert.equal(plugins.length, 12, '鎖檔有 12 包內建插件');
  const pluginDecls = decls.filter((d) => d._kind === 'plugin').map((d) => d.id).sort();
  assert.deepEqual(pluginDecls, [...plugins].sort(), '插件層剛好列出這 12 包');
  const mounts = serverMounts();
  assert.equal(mounts.length, 17, 'index.js 掛了 17 組 mount*（T-026 加 mountHandoffFull、T-036 S9 帳號路由合併成 mountAccount）');
  assert.deepEqual(coverageErrors({ plugins, mounts, decls }), [], '每組路由只出現在一份宣告裡、每包插件都有宣告');
  for (const [m, id] of Object.entries(PLUGIN_MOUNTS)) {
    const owner = decls.find((d) => mountsOf(d).includes(m));
    assert.ok(owner && owner._kind === 'plugin' && owner.id === id, `${m} 歸 ${id} 插件宣告（實際：${owner && owner._src}）`);
  }
  for (const m of CORE_MOUNTS) {
    const owner = decls.find((d) => mountsOf(d).includes(m));
    assert.ok(owner && owner._kind === 'module', `${m} 歸 v2/modules（實際：${owner && owner._src}）`);
  }
  for (const id of CORE6) assert.ok(byId(id) && byId(id)._kind === 'module', `核心功能 ${id} 有宣告`);
  const text = md();
  for (const m of mounts) assert.ok(text.includes('`' + m + '`'), `features.md 列出 ${m}`);
  for (const id of [...plugins, ...CORE6]) assert.ok(text.includes(`## ${id}`) || text.includes(`### ${id}`), `features.md 列出 ${id}`);
});

test('AC1.2 manifest 或路由多出未宣告項目時守門測試報紅', () => {
  const plugins = [...builtinPlugins(), 'fake-plugin'];
  const mounts = [...serverMounts(), 'mountFake'];
  const a = coverageErrors({ plugins, mounts: serverMounts(), decls });
  assert.ok(a.length > 0 && a.some((e) => e.includes('fake-plugin')), '多一包插件：點名 fake-plugin');
  const b = coverageErrors({ plugins: builtinPlugins(), mounts, decls });
  assert.ok(b.length > 0 && b.some((e) => e.includes('mountFake')), '多一組路由：點名 mountFake');
  // 同一組 mount 出現在兩份宣告也算錯
  const dup = [...decls, { id: 'dup', _src: 'fake', _kind: 'module', entry: [{ mount: 'mountSpec', at: 'v2/server/index.js:411' }] }];
  assert.ok(coverageErrors({ plugins: builtinPlugins(), mounts: serverMounts(), decls: dup }).some((e) => e.includes('mountSpec')), '重複歸屬點名 mountSpec');
});

test('AC1.3 模組宣告的證據路徑都指向存在的檔案與行號', () => {
  assert.deepEqual(evidenceErrors(decls), [], '每個 entry[].at、files[] 的路徑存在、行號不超過檔案行數');
  // 檢查函式本身：不存在的檔、超出行數都要抓得到
  const bad = [{ id: 'x', _src: 'fake', entry: [{ what: 'a', at: 'v2/nope.js:1' }], files: ['v2/server/index.js:99999', 'v2/server/index.js'] }];
  const errs = evidenceErrors(bad);
  assert.equal(errs.length, 2, '兩個壞證據：' + errs.join('；'));
  assert.ok(errs.some((e) => e.includes('v2/nope.js')) && errs.some((e) => e.includes('99999')));
});

test('AC1.4 對話快照兩段信任時間照實記錄', () => {
  const c = byId('conversations');
  assert.ok(c, '有 conversations 宣告');
  const inv = [].concat(c.invariants).join('\n');
  assert.match(inv, /沒有監看 1500ms、有監看 10000ms/, '宣告的 invariants 寫兩段');
  // 引用的行號照目前的程式找：掃描 v2/server 實際出現 `index.trustMs =` 的處（T-036 S2 起在 watchhub.js；不寫死檔名與數量），加 convindex.js 的預設值
  const linesWith = (f, re) => fs.readFileSync(path.join(REPO, f), 'utf8').split(/\r?\n/).flatMap((l, i) => (re.test(l) ? [`${f}:${i + 1}`] : []));
  const hits = trustMsLines();
  assert.ok(hits.length >= 1, '至少一處切換');
  for (const h of hits) {
    const [f, n] = [h.slice(0, h.lastIndexOf(':')), Number(h.slice(h.lastIndexOf(':') + 1))];
    assert.match(fs.readFileSync(path.join(REPO, f), 'utf8').split(/\r?\n/)[n - 1], /index\.trustMs =/, `${h} 確實含 index.trustMs =`);
  }
  assert.ok(hits.every((h) => h.startsWith('v2/server/watchhub.js:')), '監看中樞的切換都在 watchhub.js：' + hits.join('、'));
  const refs = [...hits, ...linesWith('v2/core/convindex.js', /trustMs = 1500/)];
  assert.equal(refs.length, hits.length + 1, '切換處加一處預設值：' + refs.join('、'));
  const text = md();
  assert.match(text, /沒有監看 1500ms、有監看 10000ms/, 'features.md 也照實寫');
  for (const ref of refs) {
    assert.ok(inv.includes(ref), `宣告附 ${ref}`);
    assert.ok(text.includes(ref), `features.md 附 ${ref}`);
  }
});

test('AC10.1 trustMs 依實際出現處同步、監看入口改指 watchhub.js', () => {
  const inv = [].concat(byId('conversations').invariants).join('\n');
  const text = md();
  const hits = trustMsLines();
  assert.ok(hits.length >= 1);
  for (const h of hits) { assert.ok(inv.includes(h), `宣告附 ${h}`); assert.ok(text.includes(h), `features.md 附 ${h}`); }
  // what 型入口的 at 指向的檔必須真的含對應關鍵字（搬走邏輯後不會靜默指到舊處）
  const KEY = { knowledge: ['tech-kb', 'tech-kb 監看'], handoff: ['handoff', 'handoff 監看'], grill: ['ASK_DIR', 'asks/'] };
  for (const [id, [kw, label]] of Object.entries(KEY)) {
    const d = byId(id);
    const e = d.entry.find((x) => !x.mount && x.what.includes(label));
    assert.ok(e, `${id} 有「${label}」入口`);
    assert.equal(e.at, 'v2/server/watchhub.js', `${id} 的監看入口改指 watchhub.js`);
    assert.ok(d.files.includes('v2/server/watchhub.js'), `${id} 的 files 含 watchhub.js`);
    assert.ok(fs.readFileSync(path.join(REPO, e.at), 'utf8').includes(kw), `watchhub.js 含關鍵字 ${kw}`);
  }
});

test('AC10.4 WS 入口改指 wshub.js，文件同步', () => {
  // what 型入口：at 指向的檔必須真的含對應關鍵字（搬走邏輯後不會靜默指到舊處）
  const KEY = { pty: ['hello', 'WS /ws'], terminal: ['startShell', 'WS start'], termshare: ['takeOver', 'WS hi'] };
  for (const [id, [kw, label]] of Object.entries(KEY)) {
    const d = byId(id);
    const e = d.entry.find((x) => !x.mount && x.what.includes(label));
    assert.ok(e, `${id} 有「${label}」入口`);
    assert.equal(e.at, 'v2/server/wshub.js', `${id} 的 WS 入口改指 wshub.js`);
    assert.ok(d.files.includes('v2/server/wshub.js'), `${id} 的 files 含 wshub.js`);
    assert.ok(fs.readFileSync(path.join(REPO, e.at), 'utf8').includes(kw), `wshub.js 含關鍵字 ${kw}`);
  }
  const doc = (n) => fs.readFileSync(path.join(REPO, 'docs/AI', n), 'utf8');
  const wf = doc('workflow.md');
  assert.ok(wf.includes('v2/server/wshub.js') && wf.includes('v2/server/watchhub.js'), 'workflow.md 的程式碼配置列出 wshub.js 與 watchhub.js');
  // 文件裡描述 WS 位置的句子不再指向 index.js
  assert.match(doc('termshare.md'), /v2\/server\/wshub\.js/);
  assert.doesNotMatch(doc('termshare.md'), /server\/index\.js. 的共用終端段落/);
  assert.match(doc('terminal.md'), /server\/wshub\.js/);
  assert.doesNotMatch(doc('terminal.md'), /走 `server\/index\.js` 獨立的分支/);
  for (const n of ['INDEX.md', 'livestatus.md', 'agents-session.md', 'remote.md']) assert.ok(doc(n).length > 0, n);
});

test('AC2.1 每份模組宣告都有完整的欄位', () => {
  assert.deepEqual(KEYS, ['id', 'purpose', 'entry', 'data', 'external', 'files', 'tests', 'docs', 'invariants', 'mergeCandidates']);
  assert.deepEqual(declErrors(decls), [], '每份宣告 10 個鍵都在、都不是空的');
  for (const d of decls) {
    assert.ok(Array.isArray(d.entry), `${d._src} 的 entry 是陣列`);
    for (const e of d.entry) if (e.mount) assert.ok(e.at, `${d._src} 的 ${e.mount} 有 at`);
  }
  const text = md();
  for (const k of KEYS.slice(1)) assert.ok(text.includes(`**${LABELS[k]}**`), `features.md 用中文欄名「${LABELS[k]}」`);
  assert.deepEqual(Object.values(LABELS), ['目的', '入口', '資料', 'app 外讀寫', '檔案', '測試', '文件', '不變量', '合併候選']);
});

test('AC2.2 會碰全域或專案設定的模組都在宣告中被標出', () => {
  const want = { plugins: 'v2/core/plugins.js:380-391', discover: 'v2/core/plugins.js:163-191', ctxwin: 'v2/core/ctxwin.js:20-34' };
  for (const [id, at] of Object.entries(want)) {
    const d = byId(id);
    assert.ok(d, `有 ${id} 宣告`);
    assert.ok(Array.isArray(d.external) && d.external.length, `${id} 的 external 不是「無」`);
    assert.ok(d.external.some((x) => x.at === at && /讀|寫/.test(x.rw || '')), `${id} 標出讀寫 app 外設定並附 ${at}`);
  }
});

// 依據 T-042（S4，D2）：合併候選保留紀錄，note 改成「已由 T-042 收成『需求』入口」；頂列只剩需求鈕、舊三 id 不存在
test('AC2.3 需求三功能標為合併候選且已由 T-042 收成需求入口', () => {
  const trio = ['vibe', 'grill', 'spec'];
  for (const id of trio) {
    const d = byId(id);
    assert.ok(Array.isArray(d.mergeCandidates), `${id} 有合併候選`);
    for (const o of trio.filter((x) => x !== id)) {
      const m = d.mergeCandidates.find((x) => x.with === o);
      assert.ok(m, `${id} 標 ${o} 為合併候選`);
      assert.match(m.note, /已由 T-042 收成「需求」入口/, `${id}↔${o} 註明已由 T-042 完成`);
      assert.doesNotMatch(m.note, /R4|這次不動入口/, `${id}↔${o} 不再寫交給 R4／這次不動入口`);
    }
  }
  const html = fs.readFileSync(path.join(REPO, 'v2', 'web', 'index.html'), 'utf8');
  assert.ok(html.includes('id="req-btn"'), '頂列有需求鈕');
  for (const b of ['vibe-btn', 'grill-btn', 'spec-btn']) assert.ok(!html.includes(`id="${b}"`), `頂列不再有 ${b}`);
});

// T-042 S4（AC9.1）：index.html 刪 3 行加 1 行後，指向 index.html 的 at 行號同步，且那一行含對應 id
test('AC9.1 module.json at 行號、mergeCandidates note 與 features.md 同步', () => {
  const lines = fs.readFileSync(path.join(REPO, 'v2', 'web', 'index.html'), 'utf8').replace(/\r\n/g, '\n').split('\n');
  const want = { vibe: [30, 'req-btn'], grill: [30, 'req-btn'], spec: [30, 'req-btn'], remote: [29, 'pc-btn'], conversations: [47, 'convlist'], knowledge: [50, 'kb-btn'], handoff: [51, 'issues-btn'], sidebar: [62, 'inspector'] };
  for (const [id, [n, el]] of Object.entries(want)) {
    const d = byId(id);
    const e = (d.entry || []).find((x) => /^v2\/web\/index\.html:\d+$/.test(x.at || ''));
    assert.ok(e, `${id} 有指 index.html 的入口`);
    assert.equal(e.at, `v2/web/index.html:${n}`, `${id} 的 at`);
    assert.ok(lines[n - 1].includes(`id="${el}"`), `${id}：第 ${n} 行含 id="${el}"`);
  }
  const md = fs.readFileSync(path.join(REPO, 'docs', 'AI', 'features.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(md, renderFeatures(loadDecls()), 'features.md＝renderFeatures(宣告)');
  assert.ok(!md.includes('這次不動入口'), 'features.md 不再寫這次不動入口');
});

test('AC2.4 模組宣告缺欄位時守門測試報紅並點名', () => {
  const full = (id) => ({ id, _src: `fake/${id}.module.json`, purpose: 'p', entry: [{ what: 'x', at: 'package.json' }], data: '無', external: '無', files: ['package.json'], tests: ['v2/test/core.test.js'], docs: '無', invariants: '無', mergeCandidates: '無' });
  const a = full('no-inv'); delete a.invariants;
  const b = { ...full('empty-tests'), tests: [] };
  const errs = declErrors([a, b, full('ok')]);
  assert.equal(errs.length, 2, '只點名兩份');
  assert.deepEqual(errs.find((e) => e.id === 'no-inv').missing, ['invariants']);
  assert.deepEqual(errs.find((e) => e.id === 'empty-tests').missing, ['tests']);
  assert.ok(!errs.some((e) => e.id === 'ok'));
  // 路由項目少了 at
  const c = { ...full('no-at'), entry: [{ mount: 'mountX' }] };
  assert.ok(declErrors([c])[0].problems.some((p) => p.includes('mountX')), 'mount 沒有 at 也點名');
});

test('AC2.5 features.md 與模組宣告同步且不同步時報紅', () => {
  const index = fs.readFileSync(path.join(REPO, 'docs', 'AI', 'INDEX.md'), 'utf8');
  assert.match(index, /\]\(features\.md\)/, 'INDEX 登記 features.md');
  assert.match(md(), /^# .+\n\n- 涵蓋：/, 'docs/AI 的格式：標題＋「涵蓋」一行');
  assert.equal(renderFeatures(decls), md(), '記憶體裡重產一次，內容完全相同');
  assert.equal(syncError(decls, md()), null);
  const changed = decls.map((d) => (d.id === 'spec' ? { ...d, purpose: d.purpose + '（改過）' } : d));
  const err = syncError(changed, md());
  assert.ok(err, '改了 purpose 沒重產：報紅');
  assert.match(err, /node tools\/features\.mjs/, '訊息提示要跑 node tools/features.mjs');
});

test('AC2.6 模組宣告不改 plugin.json 與鎖檔', () => {
  const lock = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
  const manifests = readManifests();
  assert.deepEqual(lockErrors(manifests, lock), []);
  for (const [id, m] of Object.entries(manifests)) {
    assert.equal(manifestHash(m), lock[id].hash, `${id} 的 plugin.json 內容與鎖檔相同（沒有塞宣告欄位）`);
    for (const k of ['purpose', 'entry', 'invariants', 'mergeCandidates']) assert.ok(!(k in m), `${id} 的 plugin.json 沒有 ${k}`);
    assert.ok(fs.existsSync(path.join(REPO, 'features', id, 'module.json')), `${id} 有獨立的 module.json`);
  }
});

// ── S2：模組與測試的對照（D8：每份宣告至少一支會紅綠、npm test 會跑的測試） ──
test('AC3.1 每個模組都對應至少一支 npm test 會跑的測試', () => {
  assert.deepEqual(testErrors(decls), [], '每份宣告的 tests 都存在、npm test 都會跑');
  for (const d of decls) assert.ok(Array.isArray(d.tests) && d.tests.length >= 1, `${d._src} 至少一支測試`);
});

test('AC3.2 模組測試不存在或被 npm test 排除時守門測試報紅', () => {
  const fake = [
    { id: 'ghost', _src: 'fake/ghost.module.json', tests: ['v2/test/nope.test.js'] },
    { id: 'unlisted', _src: 'fake/unlisted.module.json', tests: ['v2/test/core.test.js'] },
    { id: 'none', _src: 'fake/none.module.json', tests: '無' },
  ];
  const errs = testErrors(fake, { excluded: new Map([['core.test.js', '假的排除']]) });
  assert.equal(errs.length, 3, errs.join('\n'));
  assert.ok(errs.some((e) => e.includes('ghost') && e.includes('v2/test/nope.test.js') && e.includes('不存在')), '點名不存在的測試檔');
  assert.ok(errs.some((e) => e.includes('unlisted') && e.includes('v2/test/core.test.js') && e.includes('EXCLUDED')), '點名被排除、npm test 不會跑的測試檔');
  assert.ok(errs.some((e) => e.includes('none') && e.includes('沒有測試')), '「無」也算缺測');
});

// ── T-036 S7：git 與 devflow 的歸屬文字（狀態與分支屬核心，devflow 只擁有 reorganize 與 b-wrap／b-review／b-test） ──
const OLD_OWNERSHIP = ['devflow 插件的後端', '/api/git 由 devflow 插件的閘門管'];
const ownershipErrors = (gitText, devflowPurpose) => {
  const errs = [];
  for (const old of OLD_OWNERSHIP) if (gitText.includes(old)) errs.push(`git.module.json 含舊歸屬字句「${old}」`);
  if (/status|狀態|分支/.test(devflowPurpose)) errs.push('devflow module.json 的 purpose 把 status／分支寫成 devflow 擁有');
  return errs;
};
const readRaw = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');

test('AC6.1 git 與 devflow 宣告的歸屬文字已改寫', () => {
  const gitRaw = readRaw('v2/modules/git.module.json');
  const dev = JSON.parse(readRaw('features/devflow/module.json'));
  assert.deepEqual(ownershipErrors(gitRaw, dev.purpose), []);
  const git = JSON.parse(gitRaw);
  assert.match(git.purpose, /狀態與分支屬於核心/);
  assert.ok(git.invariants.some((s) => s.includes('/api/git/reorganize 由 devflow 插件的閘門管')), 'git 寫明只有 reorganize 由 devflow 閘門管');
  for (const k of ['reorganize', 'b-wrap', 'b-review', 'b-test']) assert.ok(dev.purpose.includes(k), `devflow purpose 提到 ${k}`);
  assert.match(readRaw('docs/AI/sidebar.md'), /GET \/api\/git\/status[^\n]*不屬於 devflow/);
  assert.match(readRaw('docs/AI/plugins.md'), /devflow[^\n]*reorganize[^\n]*b-wrap/);
  assert.equal(syncError(loadDecls(), md()), null, 'features.md 與宣告同步');
});

test('AC6.2 歸屬文字退回舊說法時 features-map 轉紅', () => {
  const gitRaw = readRaw('v2/modules/git.module.json');
  const dev = JSON.parse(readRaw('features/devflow/module.json'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-tmp-s7-'));
  try {
    const copy = path.join(tmp, 'git.module.json');
    fs.writeFileSync(copy, gitRaw.replace('/api/git/reorganize 由 devflow 插件的閘門管', '/api/git 由 devflow 插件的閘門管'));
    const errs = ownershipErrors(fs.readFileSync(copy, 'utf8'), dev.purpose);
    assert.ok(errs.some((e) => e.includes('git.module.json') && e.includes('/api/git 由 devflow 插件的閘門管')), errs.join('\n'));
    const errs2 = ownershipErrors(gitRaw + '（devflow 插件的後端）', '分支與狀態');
    assert.equal(errs2.length, 2);
    fs.writeFileSync(copy, gitRaw);
    assert.deepEqual(ownershipErrors(fs.readFileSync(copy, 'utf8'), dev.purpose), []);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('AC9.1 帳號宣告合一且 mount 數為 17', () => {
  assert.ok(!fs.existsSync(path.join(REPO, 'v2', 'modules', 'agent-account.module.json')), 'agent-account 宣告已刪');
  assert.ok(!fs.existsSync(path.join(REPO, 'v2', 'server', 'routes', 'agentaccount.js')), 'routes/agentaccount.js 已刪');
  const acct = byId('account');
  assert.ok(acct && !decls.some((d) => d.id === 'agent-account'), '只剩 account 一份');
  assert.ok(!JSON.stringify(acct.mergeCandidates).includes('agent-account'), 'account 不再有 agent-account 的合併候選');
  for (const t of ['v2/test/agent-account.test.js', 'v2/test/agent-account-cli.test.js']) assert.ok(acct.tests.includes(t), `tests 列 ${t}`);
  const idx = fs.readFileSync(path.join(REPO, 'v2', 'server', 'index.js'), 'utf8');
  const mounts = [...idx.matchAll(/^\s*(mount[A-Z]\w*)\(/gm)].map((m) => m[1]);
  assert.equal(mounts.length, 17);
  assert.ok(!mounts.includes('mountAgentAccount') && mounts.includes('mountAccount'));
  assert.deepEqual(serverMounts().sort(), [...mounts].sort());
  assert.ok(!CORE_MOUNTS.includes('mountAgentAccount') && !CORE6.includes('agent-account'));
  const claudeMd = fs.readFileSync(path.join(REPO, 'CLAUDE.md'), 'utf8');
  const line = claudeMd.split('\n').find((l) => l.startsWith('- 索引——插件：'));
  assert.ok(line && line.includes('account') && !line.includes('agent-account'), 'CLAUDE.md 的模組索引沒有 agent-account');
});
