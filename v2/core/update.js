// 更新檢查：原始碼版（App 根目錄有 .git）比對 origin/<目前分支>；打包版用 gh 讀最新 Release 比版號。狀態形狀為 API／WS 共用。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { Store } from './store.js';
import { ensureShellPath } from './claude.js';

export const RELEASE_REPO = 'foolspark/overworkbench';

export const UPDATE_FILE = path.join(DATA_DIR, 'update.json');

const EMPTY = () => ({ mode: 'source', current: null, latest: null, behind: 0, ahead: 0, items: [], url: null, available: false, checkedAt: null, error: null });
const normalize = (v) => ({ ...EMPTY(), ...(v && typeof v === 'object' ? v : {}) });

const git = (cwd, args, timeout = 30000) => new Promise((resolve) => {
  execFile('git', args, { cwd, windowsHide: true, timeout, maxBuffer: 4 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (e, out, err) =>
    resolve({ ok: !e, out: String(out || '').trim(), err: String(err || '').trim() || (e ? String(e.message || e) : '') }));
});

const readVersion = (text) => { try { return JSON.parse(text).version || null; } catch { return null; } };

/** semver 比較（含 prerelease）：a 較新回正數、相同 0、較舊負數；任一邊不是 semver 回 null。 */
export function compareSemver(a, b) {
  const parse = (v) => { const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(String(v || '').trim()); return m && { n: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split('.') : [] }; };
  const x = parse(a), y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] > y.n[i] ? 1 : -1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) return +p > +q ? 1 : -1;
    if (pn !== qn) return pn ? -1 : 1;
    return p > q ? 1 : -1;
  }
  return 0;
}

// GH_BIN 可指向 .mjs/.js（測試用假 gh），會用目前的 node 執行
const ghCommand = () => {
  const env = process.env.GH_BIN;
  if (env) return /\.(c|m)?js$/i.test(env) ? [process.execPath, env] : [env];
  return ['gh'];
};

const gh = async (args, timeout = 30000) => { await ensureShellPath(); return new Promise((resolve) => {
  const [cmd, ...pre] = ghCommand();
  execFile(cmd, [...pre, ...args], { windowsHide: true, timeout, maxBuffer: 4 << 20, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } }, (e, out, err) =>
    resolve({ ok: !e, missing: e?.code === 'ENOENT', out: String(out || '').trim(), err: String(err || '').trim() || (e ? String(e.message || e) : '') }));
}); };

const ghError = (r) => {
  if (r.missing) return '找不到 gh：請先安裝 GitHub CLI（https://cli.github.com），再執行 gh auth login 登入';
  if (/auth login|not logged|HTTP 401|bad credentials|GH_TOKEN/i.test(r.err)) return 'gh 尚未登入：請在終端機執行 gh auth login';
  if (/HTTP 404|Not Found/i.test(r.err)) return '讀不到最新 Release：還沒有發布，或目前的 gh 帳號沒有 foolspark/overworkbench 的存取權限';
  return `gh 執行失敗：${r.err.split('\n')[0].slice(0, 200)}`;
};

/** 建立更新檢查器；root 是 App 根目錄，file 是結果存檔位置。 */
export function createUpdater({ root, file = UPDATE_FILE } = {}) {
  const store = new Store(file, normalize);
  let running = null;

  const mode = () => (fs.existsSync(path.join(root, '.git')) ? 'source' : 'packaged');

  async function checkSource() {
    const branch = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (!branch.ok || !branch.out || branch.out === 'HEAD') throw new Error('目前不在分支上，無法比對遠端');
    if (!(await git(root, ['fetch', 'origin'])).ok) throw new Error('無法連線遠端（未設定 origin 或離線）');
    const remote = `origin/${branch.out}`;
    const cnt = await git(root, ['rev-list', '--left-right', '--count', `HEAD...${remote}`]);
    if (!cnt.ok) throw new Error(`遠端沒有 ${remote}`);
    const [ahead, behind] = cnt.out.split(/\s+/).map((n) => Number(n) || 0);
    const [headSha, remoteSha, log, remotePkg, localPkg] = await Promise.all([
      git(root, ['rev-parse', '--short', 'HEAD']),
      git(root, ['rev-parse', '--short', remote]),
      behind ? git(root, ['log', '--format=%s', '-n', '50', `HEAD..${remote}`]) : { out: '' },
      git(root, ['show', `${remote}:package.json`]),
      fsp.readFile(path.join(root, 'package.json'), 'utf8').catch(() => ''),
    ]);
    return {
      mode: 'source',
      current: { version: readVersion(localPkg), commit: headSha.out || null },
      latest: { version: remotePkg.ok ? readVersion(remotePkg.out) : null, commit: remoteSha.out || null, id: remoteSha.out || null },
      behind, ahead,
      items: log.out ? log.out.split('\n') : [],
      url: null,
      available: behind > 0 && ahead === 0,
    };
  }

  async function checkPackaged() {
    const version = readVersion(await fsp.readFile(path.join(root, 'package.json'), 'utf8').catch(() => ''));
    const r = await gh(['api', `repos/${RELEASE_REPO}/releases/latest`]);
    if (!r.ok) throw new Error(ghError(r));
    let rel; try { rel = JSON.parse(r.out); } catch { throw new Error('gh 回傳的內容不是 JSON'); }
    const tag = String(rel?.tag_name || '');
    const remote = tag.replace(/^v/i, '');
    const cmp = compareSemver(remote, version);
    if (!tag || cmp === null) throw new Error(`無法比較版號（本機 ${version || '?'}、Release ${tag || '?'}）`);
    return {
      mode: 'packaged',
      current: { version, commit: null },
      latest: { version: remote, commit: null, id: tag },
      behind: 0, ahead: 0,
      items: String(rel.body || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 50),
      url: rel.html_url || `https://github.com/${RELEASE_REPO}/releases/tag/${tag}`,
      available: cmp > 0,
    };
  }

  async function run() {
    const m = mode();
    const checkedAt = Date.now();
    try {
      const r = await (m === 'source' ? checkSource() : checkPackaged());
      return await store.update(() => ({ ...r, checkedAt, error: null }));
    } catch (e) {
      const version = readVersion(await fsp.readFile(path.join(root, 'package.json'), 'utf8').catch(() => ''));
      return store.update((d) => { d.mode = m; d.checkedAt = checkedAt; d.error = String(e.message || e); if (!d.current && version) d.current = { version, commit: null }; });
    }
  }

  return {
    /** 目前狀態（啟動時為上次存檔的結果）。 */
    get: () => store.get(),
    /** 立刻檢查一次；已有檢查進行中就共用它的結果。 */
    check: () => (running ||= run().finally(() => { running = null; })),
  };
}

/** 定時檢查：sync(true) 立即檢查一次並每 5 分鐘一次、sync(false) 停止；已在跑時重複 sync(true) 不重排。 */
export function createUpdateSchedule({ updater, onStatus, intervalMs = 5 * 60 * 1000 }) {
  let timer = null;
  const tick = () => updater.check().then(onStatus).catch(() => {});
  return {
    sync(enabled) {
      if (!enabled) { clearInterval(timer); timer = null; return; }
      if (timer) return;
      timer = setInterval(tick, intervalMs); timer.unref?.();
      tick();
    },
  };
}
