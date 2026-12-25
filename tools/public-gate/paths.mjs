// T-017 公開閘門共用的路徑清單：scan.mjs、hooks.mjs 都從這裡取，不各自寫一份。
// 路徑一律用 repo 根目錄起算的 posix 相對路徑；結尾是「/」的代表整個資料夾。

// repo profile 掃描時略過的路徑（只在有過渡白名單的 repo profile 生效；公開 repo 不略過任何檔）。
export const REPO_PROFILE_SKIPS = Object.freeze([]);

// 規則略過清單（D28、R3）：這些檔只略過列出的規則，隱私規則照跑。
export const RULE_SKIPS = Object.freeze({
  'package-lock.json': Object.freeze(['url', 'brand']),
  'tools/public-gate/brands.json': Object.freeze(['url', 'brand']),
  'tools/public-gate/allowlist.json': Object.freeze(['url', 'brand']),
});

export const toPosix = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '');

// rel 是否落在清單內（檔名完全相同，或在清單裡的資料夾底下）
export function matchesList(rel, list) {
  const p = toPosix(rel);
  return list.some((e) => (e.endsWith('/') ? p.startsWith(e) : p === e));
}

export const isRepoProfileSkipped = (rel) => matchesList(rel, REPO_PROFILE_SKIPS);
export const skippedRulesFor = (rel) => RULE_SKIPS[toPosix(rel)] || [];
