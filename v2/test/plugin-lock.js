// 內建插件 manifest 的鎖檔（v2/plugins/manifest-lock.json）：每包記下 { version, hash }，hash＝去掉 version 之後的 manifest 內容。
// 改了 manifest（例：contributes）卻沒升 App 端版號 → 內容的 hash 變了、版號還是鎖檔那一版 → 檢查失敗並點名那包（T-011 AC13.4）。
// 升版後重產鎖檔：node v2/test/plugin-lock.js --write
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FEATURES_ROOT, MARKETPLACE_ROOT } from '../core/plugin-roots.js';
import { fileURLToPath } from 'node:url';

export const PLUGINS_DIR = FEATURES_ROOT;
export const LOCK_FILE = path.join(MARKETPLACE_ROOT, 'manifest-lock.json');
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
export const manifestHash = (m) => { const { version, ...rest } = m; return crypto.createHash('sha256').update(JSON.stringify(canon(rest))).digest('hex').slice(0, 16); };
export function readManifests(root = PLUGINS_DIR) {
  return Object.fromEntries(fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && fs.existsSync(path.join(root, d.name, 'plugin.json')))
    .map((d) => [d.name, JSON.parse(fs.readFileSync(path.join(root, d.name, 'plugin.json'), 'utf8'))]));
}
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
/** manifests（{ id: plugin.json 內容 }）對鎖檔：內容變了而版號沒比鎖檔新＝錯（點名包 id）；版號倒退也算錯。回錯誤訊息陣列 */
export function lockErrors(manifests, lock) {
  const out = [];
  for (const [id, m] of Object.entries(manifests)) {
    const l = lock[id]; if (!l) continue; // 新包：沒有前一版可比
    if (newer(l.version, m.version)) out.push(`${id}：版號 ${m.version} 比鎖檔的 ${l.version} 舊`);
    else if (manifestHash(m) !== l.hash && m.version === l.version) out.push(`${id}：plugin.json 內容改了，App 端版號還是 ${m.version}（要升版、補 CHANGELOG，再重產鎖檔）`);
  }
  return out;
}
export const makeLock = (manifests) => Object.fromEntries(Object.entries(manifests).sort(([a], [b]) => a.localeCompare(b)).map(([id, m]) => [id, { version: m.version, hash: manifestHash(m) }]));
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--write'))
  fs.writeFileSync(LOCK_FILE, JSON.stringify(makeLock(readManifests()), null, 2) + '\n');
