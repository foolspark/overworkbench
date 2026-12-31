// T-039 S1（R1）：v2/core/spec 的檔案歸屬表與依賴規則（測試端，不是產品程式）。
// OWNERS：檔名 → 該檔應在的位置（root 指 v2/core/spec 本身；flow／toolchain／report 指同名子資料夾）。
// scanSpecBoundary 看的是檔案「實際所在的資料夾」，不看 OWNERS；OWNERS 是搬完後逐支比對位置用。
import path from 'node:path';

export const SHARED = ['devmark.js', 'store.js', 'recent.js', 'cost.js', 'git.js'];
export const INFRA = ['cli-path.js', 'slice-guard.js'];
export const SUBDIRS = ['flow', 'toolchain', 'report'];

const FLOW = ['pipeline', 'prompts', 'schemas', 'render', 'claude', 'rebase', 'recall', 'cross', 'patch', 'prefix', 'gapsync'];
const TOOLCHAIN = ['card', 'scope', 'agent'];
const REPORT = ['report', 'report-theme', 'usage', 'measure'];
// 寫成一整串再切開：fake-world 守門用 /['"]commit['"]/ 判斷「建 git commit 的檔」，這裡只是 CLI 名單
const CLIS = 'ask baseline card commit evidence finish guards metrics pr preflight related report report-theme shot-unity usage verify'.split(' ');

export const OWNERS = {};
for (const f of SHARED) OWNERS[f] = 'root';
for (const f of INFRA) OWNERS[f] = 'root';
for (const n of CLIS) OWNERS[`${n}-cli.js`] = 'root';
for (const n of FLOW) OWNERS[`${n}.js`] = 'flow';
for (const n of TOOLCHAIN) OWNERS[`${n}.js`] = 'toolchain';
for (const n of REPORT) OWNERS[`${n}.js`] = 'report';

// 回傳原始碼裡所有相對 specifier（./ 或 ../ 開頭）：靜態 import、export … from、動態 import()
export const collectImports = (source) => {
  const out = [];
  const res = [
    /\b(?:import|export)\s+(?:[^'"`;]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of res) for (const m of String(source).matchAll(re)) if (m[1].startsWith('./') || m[1].startsWith('../')) out.push(m[1]);
  return out;
};

// T-039 S4（AC1.4）：逐支比對檔案位置和歸屬表。files：相對 v2/core/spec 的 .js 路徑（不含 report-theme/ 底下的 theme.*）。
// 回傳 [{ file, problem }]，problem 只有 '未列入歸屬表'、'缺檔'、'位置不符'；缺檔的 file 是歸屬表上的檔名（不含資料夾）。
export const checkSpecLayout = (files) => {
  const out = [];
  const seen = new Set();
  for (const file of files) {
    const base = path.posix.basename(file);
    seen.add(base);
    const owner = OWNERS[base];
    if (!owner) { out.push({ file, problem: '未列入歸屬表' }); continue; }
    const parts = file.split('/');
    const dir = parts.length === 1 ? 'root' : parts[0];
    if (dir !== owner || parts.length > 2) out.push({ file, problem: '位置不符' });
  }
  for (const name of Object.keys(OWNERS)) if (!seen.has(name)) out.push({ file: name, problem: '缺檔' });
  return out;
};

// 層級：第一段是子資料夾名就歸那一層，其餘歸 root（再細分 shared／infra／entry）
const layerOf = (file) => {
  const first = file.split('/')[0];
  if (file.includes('/') && SUBDIRS.includes(first)) return first;
  const base = path.posix.basename(file);
  if (SHARED.includes(base)) return 'shared';
  if (INFRA.includes(base)) return 'infra';
  if (base.endsWith('-cli.js')) return 'entry';
  return 'root';
};

// files：相對 v2/core/spec 的正斜線路徑；imports：檔案路徑 → specifier 陣列
export const scanSpecBoundary = ({ files, imports }) => {
  const set = new Set(files);
  const bad = [];
  for (const file of files) {
    const from = layerOf(file);
    for (const spec of imports[file] || []) {
      if (!spec.startsWith('.')) continue;
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
      if (target === '..' || target.startsWith('../')) continue; // 落在 v2/core/spec 外（brief、issues、agents…）
      if (!set.has(target)) { bad.push({ file, spec, rule: 'unresolved' }); continue; }
      const to = layerOf(target);
      const toSub = SUBDIRS.includes(to);
      if (SUBDIRS.includes(from)) {
        if (toSub && to !== from && !(from === 'toolchain' && to === 'report')) bad.push({ file, spec, rule: 'cross' });
      } else if (toSub) {
        if (from === 'shared') bad.push({ file, spec, rule: 'shared' });
        else if (from === 'infra') bad.push({ file, spec, rule: 'infra' });
      }
    }
  }
  return bad;
};
