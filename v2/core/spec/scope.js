// T-029 R1：影響地圖路徑解析、路徑正規化、git 讀檔名的共用規則。
// impactPaths／inScope 照抄 Stop hook（spec-report-guard.cjs 的 impactPaths／scopeCreep），hook 不動；
// 等價測試（v2/test/spec-scope.test.js）鎖住兩邊結果相同。render.js 的 touchedPaths（8 條上限）不受影響。
import { execFileSync } from 'node:child_process';

// 影響地圖「碰到的地方」欄的全部路徑：不截斷、/ 分隔、依第一次出現順序去重；file:line 只留路徑，資料夾保留結尾 /。
// hook 排除「推測」列、不排除 URL，這裡照 hook。
export function impactPaths(specText) {
  const sec = (String(specText ?? '').split(/\r?\n## 影響地圖\r?\n/)[1] || '').split(/\r?\n## /)[0];
  const out = new Set();
  for (const row of sec.split(/\r?\n/)) {
    const cells = row.split('|').map((c) => c.trim());
    if (cells.length < 4 || /^-+$/.test(cells[2]) || cells[2] === '碰到的地方') continue;
    for (const p of cells[2].split(/[,，、;；\s]+/)) {
      const f = p.replace(/[`'"]/g, '').replace(/:\d+(-\d+)?(、\d+(-\d+)?)*$/, '').replace(/\\/g, '/');
      if (f && /[/.]/.test(f) && !/推測/.test(f)) out.add(f);
    }
  }
  return [...out];
}

// file 與某條路徑完全相同，或某條路徑以 / 結尾而 file 以它開頭
export function inScope(file, paths) {
  return (paths || []).some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p));
}

export function normPath(p) {
  return String(p ?? '').replace(/\\/g, '/').replace(/^(\.\/)+/, '');
}

// win32 上不分大小寫比對，找到後回 git 列出的寫法；找不到回 input 本身
export function matchGitPath(input, gitList) {
  const n = normPath(input);
  if (gitList.includes(n)) return n;
  if (process.platform === 'win32') {
    const low = n.toLowerCase();
    const hit = gitList.find((g) => g.toLowerCase() === low);
    if (hit) return hit;
  }
  return n;
}

// 讀 git 檔名：-c core.quotePath=false、-z 切 NUL。
// status 一律 --porcelain -z --untracked-files=all，R／C 回新舊兩個路徑；args 含 -- 時加 --literal-pathspecs。
export function gitPaths(cwd, args) {
  const a = [...args];
  const isStatus = a[0] === 'status';
  const pre = ['-c', 'core.quotePath=false'];
  if (a.includes('--')) pre.push('--literal-pathspecs');
  let rest;
  if (isStatus) {
    const extra = a.slice(1).filter((x) => !['--porcelain', '-z', '--untracked-files=all', '-uall'].includes(x));
    rest = ['status', '--porcelain', '-z', '--untracked-files=all', ...extra];
  } else {
    rest = a.includes('-z') ? a : [a[0], '-z', ...a.slice(1)];
  }
  let out = '';
  try {
    out = execFileSync('git', [...pre, ...rest], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { return []; }
  const parts = out.split('\0');
  const res = [];
  if (isStatus) {
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i];
      if (e.length < 4) continue;
      res.push(e.slice(3));
      if (/[RC]/.test(e.slice(0, 2))) { const old = parts[++i]; if (old) res.push(old); }
    }
  } else {
    for (const e of parts) if (e) res.push(e);
  }
  return [...new Set(res)];
}
