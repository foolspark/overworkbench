// v2/web/js/codeql-map.js — CodeQL 自動修正（CC-149 先行版）的對話開場指示（純函式，測試直接 import）。
// Ctrl+K「修正 CodeQL 告警」開新對話時當第一句送出；指令路徑由 /api/codeql/meta 給。
export function codeqlPrompt(cli) {
  const c = `node "${cli}"`;
  return [
    '請照下面步驟處理這個 repo 的 CodeQL 告警（全自動，不要停下來問我；push 和開 PR 只能經下面的 pr 指令，不准 push main、不准 force push、不准自己 dismiss 告警）：',
    `1. 在 repo 根跑 ${c} prepare。結束碼 3＝沒有要處理的告警，回報後結束；結束碼 1＝照錯誤訊息回報後結束；結束碼 0 時它已切到新分支 fix/codeql-<日期>，並印出批次檔與判定檔路徑。`,
    '2. 讀批次檔，逐筆打開告警位置附近的程式碼判定：fp＝誤報（能指出具體理由，例如輸入只來自本機已驗證的來源、路徑已正規化並限制在固定資料夾、只在測試裡），real＝真問題，unsure＝說不出確定理由。說不出具體理由就判 unsure，不要為了省事判 fp。',
    '3. real 和 unsure 都修：改最小範圍、照專案 CLAUDE.md 的規則與測試方式；能寫測試就先寫會失敗的測試再修。修不了或修了會破壞功能的，fixed 設 false 並在 reason 寫原因。每個規則一筆 commit，標題「fix(codeql): <規則> 短說明」。改完跑專案要求的驗證（至少 node --check 改過的 JS、跑相關測試），失敗就修到通過。',
    '4. 把判定寫成判定檔（JSON）：{ "items": [ { "n": 告警編號, "verdict": "fp|real|unsure", "reason": "一句理由", "fixed": true|false, "fix": "修法一句（fixed 時必填）" } ], "tests": "跑了哪些驗證與結果一句" }，批次裡每一筆都要有。',
    `5. 跑 ${c} pr：它會檢查判定檔、push 分支並開 PR；判定檔有問題會列出來，修好再跑。`,
    '6. 最後回報：PR 網址、修正／誤報／未修正各幾筆、每筆誤報的理由。',
  ].join('\n');
}
