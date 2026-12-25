// 測試資料：14 條涵蓋各種負責／類型／狀態組合的示範待辦。
// core.test.js 用來驗解析；`node v2/test/fixtures.js <資料夾>` 造一個拋棄式 CC_HOME 給 Electron 自檢用。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ISSUES_14 = [
  '# ISSUES', '',
  '- [ ] DEMO-01 〔我〕〔執行〕push `main`（3 筆）｜優先：高｜下一步：`git push origin main`｜完成：`git log origin/main..main` 為空',
  '- [?] DEMO-02 〔我〕〔執行〕刪除 `wip/*` 兩個分支｜等待：DEMO-01｜下一步：`git branch -D wip/a wip/b`｜完成：`git branch --list "wip/*"` 為空',
  '- [ ] DEMO-03 〔Claude〕〔執行〕README 補安裝步驟 commit｜下一步：commit `README.md`｜完成：git log 有該筆',
  '- [ ] DEMO-04 〔Claude〕〔bug〕設定頁「自動歸檔」開關失效｜優先：高｜下一步：開設定頁切換開關，讀 console｜完成：切換後重開仍保持',
  '- [?] DEMO-05 〔我〕〔決策〕是否預設開啟自動更新檢查｜優先：中｜下一步：回答 是／否｜完成：有答案',
  '- [?] DEMO-06 〔我〕〔決策〕側欄預設排序｜下一步：回答 最近訊息／建立時間／名稱｜完成：有答案',
  '- [ ] DEMO-07 〔Claude〕〔bug〕終端縮放後游標錯位｜下一步：找出 resize 沒同步的地方｜完成：縮放後游標位置正確',
  '- [?] DEMO-08 〔Claude〕〔執行〕版本 0.9.0 打包＋煙霧測試｜等待：DEMO-03～07｜下一步：照發布清單｜完成：安裝檔版本為 0.9.0、自檢全 PASS',
  '- [ ] DEMO-09 〔外部：設計師〕〔回報〕提供新版 App 圖示｜下一步：傳圖示尺寸需求｜完成：設計師回覆已交付',
  '- [ ] DEMO-10 〔外部：設計師〕〔回報〕淺色主題配色稿（兩處對比不足）｜優先：中｜下一步：傳對比檢查結果｜完成：字色對比都 ≥4.5',
  '- [ ] DEMO-11 〔外部：審稿者〕〔回報〕說明文件用語不一致｜下一步：傳用語對照表｜完成：審稿者決定改或不改',
  '- [ ] DEMO-12 〔外部：審稿者〕〔回報〕快捷鍵表漏列 `Ctrl+K`｜下一步：同上｜完成：審稿者回覆',
  '- [ ] DEMO-13 〔外部〕〔決策〕舊設定檔是否自動遷移｜優先：低｜下一步：詢問測試者｜完成：有結論',
  '- [?] DEMO-14 〔我〕〔驗證〕補測高 DPI 顯示（125%／150%／多螢幕）｜等待：DEMO-09｜下一步：照驗收清單第 3 節｜完成：3 項有結果',
  '',
].join('\r\n');
// [id 尾碼, 負責, 類型, 狀態]；有等待欄的是 [?]
export const TABLE_14 = [
  ['01', 'me', '執行', 'todo'], ['02', 'me', '執行', 'wait'], ['03', 'claude', '執行', 'todo'], ['04', 'claude', 'bug', 'todo'],
  ['05', 'me', '決策', 'wait'], ['06', 'me', '決策', 'wait'], ['07', 'claude', 'bug', 'todo'], ['08', 'claude', '執行', 'wait'],
  ['09', 'ext', '回報', 'todo'], ['10', 'ext', '回報', 'todo'], ['11', 'ext', '回報', 'todo'], ['12', 'ext', '回報', 'todo'],
  ['13', 'ext', '決策', 'todo'], ['14', 'me', '驗證', 'wait'],
];
// 舊格式範例（T-028 之前的「目前狀態」）：B8 基準線與相容測試用
export const HANDOFF_OLD = ['📌 接續', '- 目前狀態：README 補完了，設定頁與終端各剩一個 bug 要修；給設計師的兩件事已整理好，等你轉過去。',
  '- 下一步：〔我〕要預設開啟自動更新檢查嗎？（開／不開）', '- 待辦：',
  '  - [~] DEMO-03 〔Claude〕〔執行〕README 補安裝步驟 commit', '  - [?] DEMO-05 〔我〕〔決策〕是否預設開啟自動更新檢查｜優先：中'].join('\n');
// 新格式範例（T-028：主題＋目前）
export const HANDOFF_NEW = ['📌 接續', '- 主題：設定頁與終端的 bug 收尾', '- 目前：README 補完了，設定頁與終端各剩一個 bug 要修；給設計師的兩件事已整理好，等你轉過去。',
  '- 下一步：〔我〕要預設開啟自動更新檢查嗎？（開／不開）', '- 待辦：',
  '  - [~] DEMO-03 〔Claude〕〔執行〕README 補安裝步驟 commit', '  - [?] DEMO-05 〔我〕〔決策〕是否預設開啟自動更新檢查｜優先：中'].join('\n');

// 造拋棄式 CC_HOME：一個專案（含 ISSUES.md 14 條）＋一筆新格式接續的對話＋T-025 快取標示的示範對話
// `--codex`：設定裡啟用 codex（跑自檢時要設 CODEX_HOME＝<資料夾>/codex-home、CC_CODEX_BIN＝v2/test/fake-codex.cjs）
export function buildHome(home, { codex = false } = {}) {
  const proj = path.join(home, 'work', '示範專案');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'ISSUES.md'), ISSUES_14);
  const sid = '55555555-5555-4555-8555-555555555555';
  const dir = path.join(home, 'projects', proj.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, sid + '.jsonl'), [
    { type: 'user', sessionId: sid, cwd: proj, timestamp: '2026-10-21T00:00:00Z', message: { role: 'user', content: '看一下設定頁開關的問題' } },
    { type: 'ai-title', aiTitle: '設定頁開關修正', sessionId: sid },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  fs.mkdirSync(path.join(home, 'handoff'), { recursive: true });
  fs.writeFileSync(path.join(home, 'handoff', sid + '.md'), `---\nsession: ${sid}\ncwd: ${proj}\nissues: DEMO-01, DEMO-03, DEMO-05\nupdated: 2026-10-21T01:00:00.000Z\n---\n${HANDOFF_NEW}\n`);
  const cache = buildCacheDemo(home, proj, dir);
  // 待辦畫面屬於「接續與待辦」插件，全新 CC_HOME 預設不開；codex：只在明確要求時啟用（自檢要另設 CODEX_HOME＝<home>/codex-home，否則會讀真的 ~/.codex）
  fs.mkdirSync(path.join(home, 'cc-client'), { recursive: true });
  fs.writeFileSync(path.join(home, 'cc-client', 'v2-settings.json'), JSON.stringify({ plugins: { handoff: true }, ...(codex ? { agents: { codex: { enabled: true } } } : {}) }));
  return { proj, sid, ...cache };
}

// T-025 側欄快取標示的示範（時間以產生當下往回推）：最後回應 20 分鐘前（快取剩 4x 分）、2 小時前（已過期）、剛壓縮（已壓縮 8.5k）；
// 外加一筆歸檔的 claude（最後回應 10 分鐘前，歸檔不顯示）與一筆 codex rollout（$CODEX_HOME＝<home>/codex-home，其他 agent 不顯示）
function buildCacheDemo(home, proj, dir, now = Date.now()) {
  const at = (min) => new Date(now - min * 60000).toISOString();
  const usage = { input_tokens: 12, cache_read_input_tokens: 32000, cache_creation_input_tokens: 800, output_tokens: 40 };
  const turn = (id, min, ask, ans) => [
    { type: 'user', sessionId: id, cwd: proj, timestamp: at(min + 1), message: { role: 'user', content: ask } },
    { type: 'assistant', sessionId: id, cwd: proj, timestamp: at(min), message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: ans }], usage } },
  ];
  const put = (file, rows) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, rows.map((x) => JSON.stringify(x)).join('\n') + '\n'); return file; };
  const ids = { live: '25250000-0000-4000-8000-000000000001', expired: '25250000-0000-4000-8000-000000000002', compacted: '25250000-0000-4000-8000-000000000003', archived: '25250000-0000-4000-8000-000000000004', codex: '25250000-0000-4000-8000-0000000000c1' };
  put(path.join(dir, ids.live + '.jsonl'), [...turn(ids.live, 20, '快取還在的對話', '好的')]);
  put(path.join(dir, ids.expired + '.jsonl'), [...turn(ids.expired, 120, '快取已過期的對話', '好的')]);
  put(path.join(dir, ids.compacted + '.jsonl'), [...turn(ids.compacted, 10, '剛壓縮的對話', '好的'),
    { type: 'system', subtype: 'compact_boundary', sessionId: ids.compacted, cwd: proj, timestamp: at(5), content: 'Conversation compacted', compactMetadata: { trigger: 'manual', preTokens: 120000, postTokens: 8529 } },
    { type: 'user', sessionId: ids.compacted, cwd: proj, timestamp: at(5), isCompactSummary: true, message: { role: 'user', content: '摘要' } },
    { type: 'assistant', sessionId: ids.compacted, cwd: proj, timestamp: at(5), message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: '保留段' }], usage: { input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0 } } }]);
  put(path.join(home, 'cc-client', 'archive', 'conversations', ids.archived + '.jsonl'), [...turn(ids.archived, 10, '歸檔的對話', '好的')]);
  const d = new Date(now - 30 * 60000), p2 = (n) => String(n).padStart(2, '0');
  const codexHome = path.join(home, 'codex-home');
  const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`;
  const L = (t, type, payload) => ({ timestamp: t, type, payload });
  put(path.join(codexHome, 'sessions', String(d.getFullYear()), p2(d.getMonth() + 1), p2(d.getDate()), `rollout-${stamp}-${ids.codex}.jsonl`), [
    L(at(30), 'session_meta', { id: ids.codex, timestamp: at(30), cwd: proj, originator: 'codex_cli_rs', cli_version: '0.170.0', source: 'cli', model_provider: 'openai' }),
    L(at(30), 'turn_context', { cwd: proj, model: 'gpt-5-codex', effort: 'medium' }),
    L(at(15), 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'codex 的對話' }] }),
    L(at(15), 'event_msg', { type: 'user_message', message: 'codex 的對話', images: [] }),
    L(at(14), 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的' }] }),
  ]);
  return { cacheDemo: ids, codexHome };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const home = process.argv[2]; if (!home) { console.error('用法：node v2/test/fixtures.js <資料夾> [--codex]'); process.exit(1); }
  console.log(JSON.stringify(buildHome(path.resolve(home), { codex: process.argv.includes('--codex') })));
}
