// v2/test/spec-rebase-detect.fixtures.js — T-027 S2 特性測試的輸入：touchedPaths（B7）與版號檢查（B9／AC5.2）。
// 預期輸出是拆函式之前用原本的 render.js 產生後寫死在 spec-rebase-detect.test.js 裡。
export const CASES = [
  ['src/a.ts:10, src/b.ts'],
  ['`v2/core/spec/render.js:249-258、472-481`', 'v2/core/spec/render.js:298-303'],
  ['v2\\core\\x.js:1；v2/a.js（推測）', 'v2\\web\\js\\ui\\spec.js:64-66；v2/b.js:3'],
  ['推測（中）：本次掃描未逐行讀 prompts.js，行號依影響分析'],
  ['foo.js (see bar.js) \'q.js\' "r.js" https://x.example/a.js', 'package.json'],
  ['a/1.js b/2.js c/3.js d/4.js e/5.js', 'f/6.js;g/7.js，h/8.js、i/9.js j/10.js'],
  ['docs/specs/T-001_中文 檔.md:3', 'docs/specs/T-001_中文檔.md　x.md'],
  ['', '無', 'v2/a.js:1-2,3'],
];
const CL = 'v2/plugins/x/claude/.claude-plugin/plugin.json', APP = 'v2/plugins/x/plugin.json';
export const VERS = [{ file: 'package.json', version: '1.2.3' }, { file: APP, version: '1.0.2' }, { file: CL, version: '1.0.7', name: 'cc-x' }];
export const VSPEC = {
  requirements: [{ id: 'R1', text: 'x' }],
  acceptance: [
    { id: 'AC1.1', req: 'R1', kind: '正向', given: 'g', when: 'w', then: `${APP} 寫 1.0.1，cc-x 是 1.0.8`, test: 't' },
    { id: 'AC1.2', req: 'R1', kind: '邊界', given: 'g', when: 'w', then: `package.json 與 ${APP} 都是 1.1.0`, test: 't' },
    { id: 'AC1.3', req: 'R1', kind: '失敗', given: 'g', when: 'w', then: `package.json 1.2.3 與 ${APP} 1.0.2`, test: 't' },
  ],
  outOfScope: [{ text: 'x', why: 'y' }],
  baseline: [{ id: 'B1', text: `${CL} 維持 1.0.5`, where: 'src/a.js:1', verify: 'v' }],
  impactMap: [{ req: 'R1', where: 'package.json', contact: '從 1.0.0 升版', risk: '低', evidence: 'e' }, { req: '', where: 'src\\b.js', contact: '無', risk: '低', evidence: 'e' }],
  slices: [{ id: 'S1', title: 's', acs: ['AC1.1', 'AC1.2', 'AC1.3'], blockedBy: [] }], assumptions: [],
};
// 版號都和 VERS 一致（AC5.2）
export const VSPEC_OK = {
  ...VSPEC,
  acceptance: [{ id: 'AC1.1', req: 'R1', kind: '正向', given: 'g', when: 'w', then: `${APP} 是 1.0.2，package.json 是 1.2.3`, test: 't' }, { id: 'AC1.2', req: 'R1', kind: '邊界', given: 'g', when: 'w', then: 'x', test: 't' }],
  baseline: [{ id: 'B1', text: `${CL} 維持 1.0.7`, where: 'src/a.js:1', verify: 'v' }],
  impactMap: [{ req: 'R1', where: 'package.json', contact: '1.2.3', risk: '低', evidence: 'e' }],
  slices: [{ id: 'S1', title: 's', acs: ['AC1.1', 'AC1.2'], blockedBy: [] }],
};
export const OUTLINE = {
  requirements: [{ id: 'R1', text: 'x' }],
  baseline: [{ id: 'B1', text: `${APP} 是 1.0.0`, where: 'src/a.js:1', verify: 'v' }],
  impact: [{ where: 'package.json', contact: '1.0.0 與 9.9.9', risk: '低' }],
  slices: [{ id: 'S1', title: 's' }], assumptions: [],
};
