---
name: audit-refactor
disable-model-invocation: true
description: "重構後審查：殘餘程式碼參照 + Editor/場景一致性 + 編譯檢查。TRIGGER: 剛刪除或重命名 MonoBehaviour 的 public 欄位/方法/類別。SKIP: 沒刪改 public 成員的一般驗證走 unity-verify；完整開發收尾串接走 dev-wrap-up。"
---

# audit-refactor

對被修改的腳本做重構後完整性審查，找出殘餘參照與不一致。

## 使用方式

使用者提供：被修改的腳本路徑 + 本次移除或重命名的欄位/方法/類別名稱（可由對話或 git diff 推斷）。

## 流程

### Step 1：識別變更項目

從 git diff 或對話提取：
- 被移除的 public / SerializeField 欄位
- 被移除或重命名的 public 方法
- 被移除 using 所涉及的類型
- 新增欄位（判斷 Editor 腳本是否需同步）

### Step 2：全域搜尋殘餘參照

Grep `*.cs`：
- 欄位名稱（如 `healthBar`、`scoreLabel`）
- 方法名稱（如 `OpenInventory`、`CloseInventory`）
- 過濾掉其他類別中的同名變數

再 Grep 序列化資產 `*.unity` / `*.prefab` / `*.asset` 作初篩（`.cs` 搜不到不代表沒殘餘）：
- 方法名：UnityEvent 綁定的 `m_MethodName: OpenInventory`
- 欄位名：序列化欄位鍵（如 `healthBar:`）
- script guid：取自被改類別的 `.cs.meta`，找掛著該 Component 的物件

命中項以 uloop 讀 live 確認；無 uloop 時照列，並在報告註明「依磁碟 YAML、待 live 確認」。

### Step 3：Editor 腳本一致性

搜尋引用被修改類別的 Editor 腳本（Generator / CustomEditor / PropertyDrawer）：
- 不再設定已移除的欄位
- 新增欄位有被正確設定（如適用）
- 生成的 UI 結構符合 runtime 腳本期望

### Step 4：外部呼叫相容性

搜尋其他腳本對被修改類別的呼叫（`ClassName.Instance.X()` / `GetComponent<ClassName>()`），確認簽名仍正確。

### Step 5：using 語句

- 沒有多餘的 using（引用的 namespace 中無類型被使用）
- 沒有遺漏的 using（新增類型需要新 namespace）

### Step 6：編譯檢查

跑 `uloop compile`（或 `mcp__ide__getDiagnostics`）確認零編譯錯誤。
- uloop／IDE 不可用 → 報告明列「編譯檢查：未執行・待辦」，**絕不宣稱 0 error**（看程式推斷不算編譯）。
- 可選：stub 編譯（Unity API stub，HEAD vs 工作樹對照）當輔助證據，並寫明侷限（stub ≠ 真 Unity 編譯）。

### Step 7：回報

三段報告：`程式碼問題`（檔案:行號）/ `場景殘餘物件`（路徑 + 說明）/ `通過項目` ✓。
末尾加 `未驗證／待辦` 附註段：編譯是否實跑（工具與結果，或未執行原因）、場景結論是 live 讀取還是依磁碟 YAML。

## 常見 Unity 殘餘模式

- Editor Generator 仍建立已移除欄位的 UI 元件或仍設定 `controller.removedField = xxx`
- Scene 中的 Button.onClick 仍綁已移除的方法，或 GameObject 掛著不需要的 Component
- 其他腳本透過 `Instance.RemovedMethod()` 呼叫
- `Selectable.Transition` 等引用來自已不需要的 using

## Anti-patterns

- ❌ Grep 欄位/方法名不過濾同名 → 誤報其他類別的同名成員；比對所屬類別再判定
- ❌ 只查 runtime 腳本漏掉 Editor / Generator → 殘餘 UI 生成與 `controller.removedField =` 漏網
- ❌ 只做文字搜尋不跑編譯 → 型別層級的錯（缺 using、簽名不符）漏掉；Step 6 必跑
- ❌ 只靠磁碟 YAML 下場景殘餘定論 → 與 live 狀態可能不一致；YAML 只作初篩，以 uloop 讀執行期 Editor 確認（無 uloop 則標「待 live 確認」）
