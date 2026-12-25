// 歷史證據測試的略過條件：公開 repo 是全新歷史（沒有舊 repo 的 commit），docs/specs/ 也只留本機不進 repo，
// 靠這兩者比對的測試在這裡讀不到來源就略過
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// 任一個 commit 讀不到就回略過原因（給 test 的 skip 選項），都讀得到回 false
export function noCommit(...shas) {
  const miss = shas.filter((s) => {
    try { execFileSync('git', ['cat-file', '-e', `${s}^{commit}`], { cwd: REPO, stdio: 'ignore' }); return false; } catch { return true; }
  });
  return miss.length ? `沒有舊歷史的 commit ${miss.join('、')}（全新歷史的 repo），歷史比對略過` : false;
}

// 相對 repo 根的檔案或資料夾任一個不存在就回略過原因
export function noFile(...rels) {
  const miss = rels.filter((r) => !fs.existsSync(path.join(REPO, r)));
  return miss.length ? `缺 ${miss.join('、')}（匯出排除 docs/specs/），樣本比對略過` : false;
}
