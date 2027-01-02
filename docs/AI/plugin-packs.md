# 使用者插件包

- 涵蓋：`v2/core/packs.js`（格式驗證、預覽、安裝、移除、Git 來源、marketplace `overworkbench-user`）、`v2/core/git.js` 的 `clone`／`pull`／`headOf`、`v2/server/routes/plugins.js` 的 `/api/plugins/packs/*`、`v2/web/js/packs-map.js`、`v2/web/js/ui/settings.js` 的使用者包卡片與安裝框、`v2/core/themes.js` 的 `fillTheme`／`PACK_THEME_RE`、範例包 `examples/plugin-pack-sample/`、`v2/test/packs.test.js`；插件機制與 registry 見 `plugins.md`

使用者插件包＝一個資料夾或 Git repo，只收**宣告式**內容：文字動作、配色、Claude Code plugin（skills、hooks）。App 端不跑包裡的任何程式（T-011 R4）。範例在 `examples/plugin-pack-sample/`，複製一份改內容就是自己的包。

## 格式

```
<包>/
  plugin.json          必要：{ id, name, version, desc, icon?, agents? }
  actions.json         選用：文字動作的陣列（core/actions.js 的格式：id、name、text、desc、group、submit、agents）
  themes.json          選用：配色的陣列 { id, name, base, c:{ 20 個變數的一部分 } }
  claude/              選用：Claude Code plugin
    .claude-plugin/plugin.json   name 必須等於包 id（D14）
    skills/<名稱>/SKILL.md
    hooks/hooks.json             { hooks: { 事件: [{ matcher, hooks: [{ type:'command', command }] }] } }
```

- 包 id 符合 `/^[a-z][a-z0-9-]{0,30}$/`，不能和內建插件或已安裝的包撞名（D8）。
- 動作的 id 自動加上 `<包 id>-` 前綴；配色的 id 變成 `pack-<包 id>-<原 id>`（D12，不走自訂模板的 `custom-`）。配色缺的或格式錯的變數用 `base` 那套內建模板補齊（`themes.js` 的 `fillTheme`，與自訂模板共用）。
- `agents` 照內建插件的規則（只適用哪些 agent 的分頁）。動作與配色跟著**包自己的開關**，不跟「配色模板」插件。
- `settings.theme` 接受 `pack-` 格式的 id（只驗格式，`PACK_THEME_RE` 在 `themes.js`）；包關掉或移除時選用中的包配色退回 `dark`，前端找不到也畫深色（D13）。

## 禁止項

manifest（頂層或 `contributes` 底下）帶了下列任何一個，或包根目錄有程式檔，就拒絕安裝並點名違規的欄位或檔案（`packs.js` 的 `PACK_FORBIDDEN`，`packs.test.js` 的 AC8.3 逐項比對這份清單）：

- `api`：API 路由
- `routes`：路由
- `inspector`：資訊欄自訂畫面
- `menu`：頂列按鈕與選單（要有 App 端程式才畫得出來）
- `command`：命令面板指令
- `settings`：設定頁區塊
- `main`：App 端程式入口
- `js`：App 端程式
- `script`：App 端程式
- `module`：App 端程式
- `explicit`：必須明確打開的插件（使用者包一律由安裝流程打開，D1；也維持 isOn 與 registry.switch 等價，B9）
- `defaultOn`：使用者包的預設開由安裝流程寫入 `settings.plugins[<包 id>]=true`（D1）
- `tier`：三級開關（core／recommended／optional）只給內建插件；使用者包不套 tier，開關是明確布林加 `pluginBase` 退路（T-038 O-15）
- `*.js`：包根目錄（`claude/` 之外、不含 `.git`）的 `.js`／`.mjs`／`.cjs` 檔

`contributes` 只允許 `actions`、`themes`（內容放在 `actions.json`、`themes.json`）。`claude/` 底下的腳本是 Claude Code 的 hook，不算 App 端程式。

## 安裝

- 「設定 → 插件」頁頂的「安裝插件包」：來源填本機資料夾路徑，或 `https://` 的 Git 網址（可選填 branch／tag）。填 branch 或用 https 時走 Git，其他是直接複製資料夾。ssh 與其他協定不支援（D9，私有 repo 靠系統 git 既有的憑證）。
- 先**預覽**、確認才寫檔：`POST /api/plugins/packs/preview` 只驗證（Git 來源是長任務：淺 clone 到 `packs/.staging/<uuid>`），回 `previewId`＋清單；`/install` 帶 `previewId` 才複製到 `~/.claude/cc-client/packs/<id>/`（架構不變量：資料放 cc-client）、寫 `.cc-pack.json`（來源、安裝時間、驗證過的內容）；`/cancel` 丟掉預覽與暫存。
- 有 `claude/` 的包：重新產生 `packs/.claude-plugin/marketplace.json`（name＝`overworkbench-user`，每包一筆 `name＝包 id`、`source＝./<id>/claude`），再 `claude plugin marketplace list --json` → 沒登記或路徑不同就 `add <packs 路徑>`（路徑不同先 `remove`）、已登記就 `update overworkbench-user` → `plugin install <id>@overworkbench-user --scope user --json`（D7、D15）。沒有 `claude/` 的包不呼叫 claude、不列進 marketplace。Claude 端失敗就收回剛複製的那份。舊機器登記的是 `cc-workbench-user`（`LEGACY_USER_MARKETPLACE`），依路徑找出實際登記名再組 `<id>@<名>`（理由同 plugins.md 的舊名相容）；移除前也先查實際登記名。
- 成功後寫 `settings.plugins[<包 id>]=true`（預設開，D1）並 `registry.reload()`，前端收到 `changed/plugins` 重抓 registry、動作與配色。
- 開關（卡片上的「啟用」）：有 `claude/` 的同步 `claude plugin enable|disable <id>@overworkbench-user --scope user --json`（D16），失敗就不改開關。
- 更新（只有 Git 來源）：`/update` 照安裝時的網址與 branch 重新 clone 到暫存，列出新清單與 hook 的增刪改；`/update-confirm` 才在包資料夾 `git pull --ff-only`，拉下來的必須是預覽的那一版，再重新驗證、寫 `.cc-pack.json`、`plugin update`。
- 移除：有 Claude 端的先 `plugin uninstall <id>@overworkbench-user --scope user --json`，整個資料夾送進系統回收區（`sendToRecycleBin`，安全底線「刪除進回收區」；Linux 直接拒絕、什麼都不動），重新產生 marketplace、拿掉 `settings.plugins` 的鍵。
- 安裝、更新、移除只能在這台電腦上（遠端裝置 403，D6）。「其他 Claude Code 插件」清單與操作排除 `@overworkbench-user`。

## hook 預覽

hook 會在使用者每個 claude 對話裡執行，所以安裝與更新的確認框一律列出**每一條 hook 的事件名與指令全文**（等寬字、整段換行，不截斷；`packs-map.js` 的 `previewSections`）。更新時用 `hookDiff` 標出新增、變更（列新舊指令）、刪除。確認框按取消＝丟掉預覽，`packs/` 與 Claude 端都不動。

## 測試

`packs.test.js` 一律在拋棄式 `CC_HOME`：claude 經 `plugins.useFakeCli`、git 經 `packs.useFakeGit`、回收區經 `removePack(…, { recycle })` 注入；跑完比對真的 `~/.claude/cc-client/packs` 與 `cache/` 沒有新增（AC13.1）。
