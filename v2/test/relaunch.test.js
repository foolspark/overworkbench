// tools/relaunch.mjs（macOS 重新打包並重開）的可測邏輯：tools/relaunch-lib.mjs（#60）。全部用注入的假 ps／kill／fs，不碰真的行程與 dist/。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { PS_ARGS, parsePs, appProcs, ptyKids, quitApp, swapBuild, staleBackups } from '../../tools/relaunch-lib.mjs';

const APP = '/x/dist/mac-arm64/overworkbench.app';
const WHERE = { outDir: '/x/dist/mac-arm64', appName: 'overworkbench' };
const PS = [
  `  100     1 ${APP}/Contents/MacOS/overworkbench`,
  `  101   100 ${APP}/Contents/Frameworks/overworkbench Helper (Renderer).app/Contents/MacOS/overworkbench Helper (Renderer) --type=renderer`,
  `  200   100 /bin/zsh -l`,
  `  300   200 claude --settings {"statusLine":"${APP}/Contents/Resources/app/v2/core/statusline-relay.cjs"}`,
  `  999     1 /usr/bin/node tools/relaunch.mjs`,
  '',
].join('\n');

test('ps 一律帶 -ww（不讓 command 欄被 COLUMNS 截斷）', () => {
  assert.deepEqual(PS_ARGS, ['-ww', '-axo', 'pid=,ppid=,command=']);
  const src = readFileSync(new URL('../../tools/relaunch.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /spawnSync\('ps', \['-axo'/, 'relaunch.mjs 不再自己組 ps 參數');
});

test('parsePs／appProcs：只認 .app 裡的主程式與 Helper，不認參數裡帶 App 路徑的 claude，也排除自己', () => {
  const rows = parsePs(PS);
  assert.equal(rows.length, 5);
  assert.deepEqual(appProcs(rows, WHERE, 999).map((p) => p.pid), [100, 101]);
  assert.deepEqual(appProcs(rows, WHERE, 100).map((p) => p.pid), [101]);
  assert.deepEqual(ptyKids(rows, [100], WHERE).map((p) => p.pid), [200, 300], '主程式底下的子孫（shell、shell 底下的 claude），不含 Helper');
});

test('appProcs：從備份位置 .old-<時間> 開的也認得、大小寫不同也認得；相似名稱的資料夾不算', () => {
  const rows = parsePs([
    '1 0 /x/dist/mac-arm64.old-12/overworkbench.app/Contents/MacOS/overworkbench',
    '2 0 /X/Dist/mac-arm64/OverWorkbench.app/Contents/Frameworks/Helper',
    '3 0 /x/dist/mac-arm64x/overworkbench.app/Contents/MacOS/overworkbench',
    '4 0 /x/dist/mac-arm64.old-ab/overworkbench.app/Contents/MacOS/overworkbench',
  ].join('\n'));
  assert.deepEqual(appProcs(rows, WHERE, 0).map((p) => p.pid), [1, 2]);
});

test('staleBackups：只挑 <輸出資料夾>.old-<數字>', () => {
  assert.deepEqual(staleBackups(['mac-arm64', 'mac-arm64.old-1', 'mac-arm64.old-x', 'mac', 'mac.old-2', 'mac-arm64.old-3'], 'mac-arm64'), ['mac-arm64.old-1', 'mac-arm64.old-3']);
});

// 假行程表：kill 會把 pid 移除，stuck 的 pid 收不掉
const fakeProcs = ({ pids, stuck = [], quitWorks = true }) => {
  const live = new Set(pids), sig = [];
  const f = {
    sig, live, quits: [],
    deps: {
      ps: () => parsePs(PS).filter((p) => live.has(p.pid)).map((p) => `${p.pid} ${p.ppid} ${p.cmd}`).join('\n'),
      quit: (app) => { f.quits.push(app); if (quitWorks) for (const p of [100, 101]) if (!stuck.includes(p)) live.delete(p); return quitWorks ? 0 : 1; },
      kill: (pid, s) => { sig.push([pid, s]); if (!stuck.includes(pid)) live.delete(pid); },
      alive: (pid) => live.has(pid),
      sleep: async () => {},
      log: () => {},
      ...WHERE, selfPid: 999, waits: { quit: 1, term: 1, kill: 1, kids: 1 },
    },
  };
  return f;
};

test('quitApp：正常結束 → ok；殘留的終端子行程收掉', async () => {
  const f = fakeProcs({ pids: [100, 101, 200, 300] });
  const r = await quitApp(f.deps);
  assert.equal(r.ok, true);
  assert.deepEqual(f.quits, [APP], '對 App 的路徑送正常結束');
  assert.ok(!f.live.has(200) && !f.live.has(300), '終端子孫行程都被收掉');
});

test('quitApp：子行程的 pid 已被重用給別的行程（指令不同）→ 不送 signal', async () => {
  const f = fakeProcs({ pids: [100, 101, 200] });
  const ps0 = f.deps.ps;
  let n = 0;
  f.deps.ps = () => (n++ === 0 ? ps0() : ps0().replace(/^200 .*$/m, '200 1 /usr/bin/some-other-process'));
  const r = await quitApp(f.deps);
  assert.equal(r.ok, true);
  assert.ok(!f.sig.some(([p]) => p === 200), 'pid 200 已不是原本的 zsh，不可收');
});

test('quitApp：沒有在執行 → ok、什麼都不送', async () => {
  const f = fakeProcs({ pids: [200] });
  const r = await quitApp(f.deps);
  assert.equal(r.ok, true);
  assert.deepEqual(f.sig, []);
});

test('quitApp：SIGKILL 之後仍有行程活著 → ok:false 並列出 pid（呼叫端要中止，不可動 dist/）', async () => {
  const f = fakeProcs({ pids: [100, 101], stuck: [101], quitWorks: false });
  const r = await quitApp(f.deps);
  assert.equal(r.ok, false);
  assert.deepEqual(r.left, [101]);
  assert.ok(f.sig.some(([p, s]) => p === 101 && s === 'SIGKILL'));
});

// 假 fs：路徑 → 是否存在；failRm／failRename 指定要丟錯的路徑與次數
const fakeFs = (paths, { failRm = {}, failRename = {} } = {}) => {
  const has = new Set(paths);
  const under = (p) => [...has].filter((x) => x === p || x.startsWith(p + '/'));
  return {
    has,
    fs: {
      existsSync: (p) => has.has(p),
      rmSync: (p) => { if (failRm[p]-- > 0) throw Object.assign(new Error('ENOTEMPTY'), { code: 'ENOTEMPTY' }); for (const x of under(p)) has.delete(x); },
      renameSync: (a, b) => {
        if (failRename[a]-- > 0) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
        for (const x of under(a)) { has.delete(x); has.add(b + x.slice(a.length)); }
      },
    },
  };
};
const OUT = '/x/dist/mac-arm64', BAK = OUT + '.old-1';
const base = (f, pack) => ({ fs: f.fs, outDir: OUT, backup: BAK, appName: 'overworkbench', pack, log: () => {}, sleep: async () => {}, retries: 3 });

test('swapBuild：打包成功 → 開新版、刪掉備份', async () => {
  const f = fakeFs([OUT, APP]);
  const r = await swapBuild(base(f, () => { f.has.add(OUT); f.has.add(APP); return true; }));
  assert.deepEqual([r.built, r.open], [true, APP]);
  assert.ok(!f.has.has(BAK));
});

test('swapBuild：打包失敗 → 舊版搬回原位並開它', async () => {
  const f = fakeFs([OUT, APP]);
  const r = await swapBuild(base(f, () => { f.has.add(OUT); return false; }));
  assert.deepEqual([r.built, r.open], [false, APP]);
  assert.ok(f.has.has(APP) && !f.has.has(BAK + '/overworkbench.app'));
});

test('swapBuild：還原時 rmSync 暫時失敗 → 重試後照樣搬回', async () => {
  const f = fakeFs([OUT, APP], { failRm: { [OUT]: 2 } });
  const r = await swapBuild(base(f, () => { f.has.add(OUT); return false; }));
  assert.equal(r.open, APP);
});

test('swapBuild：還原一直失敗 → 改開備份位置的舊版（一定有 App 可開），回報備份路徑', async () => {
  const f = fakeFs([OUT, APP], { failRm: { [OUT]: 99 } });
  const r = await swapBuild(base(f, () => { f.has.add(OUT); return false; }));
  assert.equal(r.built, false);
  assert.equal(r.open, BAK + '/overworkbench.app');
  assert.equal(r.stranded, BAK);
});

test('swapBuild：舊版搬不開（rename 失敗）→ 不打包，照樣開舊版', async () => {
  const f = fakeFs([OUT, APP], { failRename: { [OUT]: 99 } });
  let packed = false;
  const r = await swapBuild(base(f, () => { packed = true; return true; }));
  assert.equal(packed, false);
  assert.deepEqual([r.built, r.open], [false, APP]);
});

test('swapBuild：沒有舊版、打包失敗 → 沒有 App 可開（open null）', async () => {
  const f = fakeFs([]);
  const r = await swapBuild(base(f, () => false));
  assert.deepEqual([r.built, r.open], [false, null]);
});

test('入口改名：「重新打包並重開.command」存在、舊名不在；不 pull', () => {
  const root = new URL('../../', import.meta.url);
  assert.ok(existsSync(new URL('重新打包並重開.command', root)));
  assert.ok(!existsSync(new URL('更新並重開.command', root)));
  const src = readFileSync(new URL('tools/relaunch.mjs', root), 'utf8');
  assert.doesNotMatch(src, /spawn(Sync)?\('git'|已更新並重新開啟/, '不執行 git、通知也不說「更新」');
});
