# 安全政策

## 支援的版本

只修最新一版的 [Release](https://github.com/foolspark/overworkbench/releases)。回報前請先確認問題在最新版還存在。

## 回報漏洞

**請不要開公開的 issue。** 請到 [Security → Report a vulnerability](https://github.com/foolspark/overworkbench/security/advisories/new) 私下回報，內容盡量包含：

- 受影響的版本與作業系統
- 重現步驟或概念驗證
- 可能造成的影響（例如能讀到什麼資料、能執行什麼操作）

收到後會在 7 天內回覆；確認是漏洞的，修好並發布新版後才公開細節，並在 Release 說明中致謝（不想具名可以說）。

## 特別在意的範圍

- 繞過本機 token、Host／Origin 檢查或 CSP，讓其他網頁或程式操作工作台
- 遠端存取：未配對的裝置連得進來，或遠端裝置做到只限本機的操作
- agent 金鑰或 Claude 登入 token 外流（寫進檔案、log、命令列或回傳前端）
- 檔案檢視頁的 html／svg 跳出 sandbox
- 刪除沒有進回收區而是直接刪掉使用者資料
