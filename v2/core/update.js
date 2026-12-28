// 更新檢查：原始碼版（App 根目錄有 .git）比對 origin/<目前分支>；打包版直接打 GitHub API（不需 gh、不帶 token）讀最新 Release 比版號。狀態形狀為 API／WS 共用。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { Store } from './store.js';

export const RELEASE_REPO = 'foolspark/overworkbench';

export const UPDATE_FILE = path.join(DATA_DIR, 'update.json');

const EMPTY = () => ({ mode: 'source', current: null, latest: null, behind: 0, ahead: 0, items: [], url: null, download: null, available: false, checkedAt: null, error: null });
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

// CC_RELEASE_API 可指向假 GitHub（測試用）。CC_HOME／CC_BOOT_TEST 下沒指定就 fail-closed：測試只碰假的外部世界（安全底線 6）
const releaseApi = () => {
  if (process.env.CC_RELEASE_API) return process.env.CC_RELEASE_API.replace(/\/+$/, '');
  if (process.env.CC_HOME || process.env.CC_BOOT_TEST) throw new Error('測試環境（CC_HOME）沒指定 CC_RELEASE_API，不連 GitHub');
  return 'https://api.github.com';
};

// 公開 repo 不帶 token：未登入每小時 60 次，排程每 5 分鐘一次夠用
async function fetchLatestRelease(timeout = 30000) {
  const url = `${releaseApi()}/repos/${RELEASE_REPO}/releases/latest`;
  let res;
  try {
    res = await fetch(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'overworkbench', 'x-github-api-version': '2022-11-28' }, signal: AbortSignal.timeout(timeout) });
  } catch { throw new Error('無法連線 GitHub（離線或被防火牆擋住）'); }
  if (res.status === 404) throw new Error('讀不到最新 Release：還沒有發布');
  if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) throw new Error('GitHub 暫時限制了查詢次數（未登入每小時 60 次），稍後會自動再試');
  if (!res.ok) throw new Error(`GitHub 回應 HTTP ${res.status}`);
  try { return JSON.parse(await res.text()); } catch { throw new Error('GitHub 回傳的內容不是 JSON'); }
}

export const DOWNLOAD_PREFIX = `https://github.com/${RELEASE_REPO}/releases/download/`;

/** Release 資產 → 這台電腦該下載的安裝檔 {name,url}；Windows＝NSIS setup.exe（ARM 也用 x64 版）、macOS＝zip；沒有對應的回 null。 */
export function pickDownload(assets, platform = process.platform, arch = process.arch) {
  const suffix = platform === 'win32' ? '-win-x64-setup.exe' : platform === 'darwin' ? `-mac-${arch}.zip` : null;
  const a = suffix && Array.isArray(assets) && assets.find((x) => String(x?.name || '').endsWith(suffix) && String(x?.browser_download_url || '').startsWith(DOWNLOAD_PREFIX));
  return a ? { name: a.name, url: a.browser_download_url } : null;
}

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
      download: null,
      available: behind > 0 && ahead === 0,
    };
  }

  async function checkPackaged() {
    const version = readVersion(await fsp.readFile(path.join(root, 'package.json'), 'utf8').catch(() => ''));
    const rel = await fetchLatestRelease();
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
      download: pickDownload(rel.assets),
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
