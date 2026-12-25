// T-033 S2 測試夾具：scanPrompt 基準快照用的固定 run（快照 = 483e6b3 的輸出）
export const baseRun = () => ({
  id: 'r', input: { ticketId: 'T-1', raw: '改登入流程', source: { who: '我' }, mode: 'gate' }, notes: [],
  steps: { classify: { out: { sizeGuess: 'M', restate: '重述', type: '變更', requirements: [{ id: 'R1', text: 'r', type: '變更' }], unclear: [], scanHints: ['login'] } }, scan: {} },
  decisions: [],
});
export const baseCtx = { gitLog: 'abc1234 init', head: 'abc1234', recall: [] };

// T-033 S3：事實查核提示詞基準快照用的 scan.out（快照 = 483e6b3 的 factCheckPrompt 輸出，項目不帶 singleAngle）
export const baseScanOut = () => ({
  facts: [{ q: '誰呼叫 a？', answer: '只有 b', evidence: 'b.js:3' }, { q: '有快取嗎？', answer: '沒有', evidence: 'c.js:9' }, { q: '設定在哪？', answer: 'cfg.json', evidence: 'cfg.json:1' }],
  impacts: [{ req: 'R1', area: '模組', where: 'a.js:1', finding: '改 a', contact: '', risk: '低', confidence: '高' }, { req: 'R1', area: '資料', where: 'd.js:2', finding: '改 d', contact: '', risk: '中', confidence: '中' }],
  questions: [{ id: 'Q1', question: '要不要快取？', background: '目前沒有快取', options: [{ key: 'A', text: '要', recommended: true }, { key: 'B', text: '不要', recommended: false }] }],
  docsMismatch: [], tests: [], paths: [],
});
export const withFlag = (o, flags) => ({ ...o, facts: o.facts.map((x, i) => ({ ...x, singleAngle: !!flags?.facts?.includes(i) })), impacts: o.impacts.map((x, i) => ({ ...x, singleAngle: !!flags?.impacts?.includes(i) })) });
