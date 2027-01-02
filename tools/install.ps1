<#
  Overworkbench 安裝檢查（雙擊專案根目錄的「安裝.cmd」）：逐項偵測，缺的才問要不要裝，可重複執行。
    -Check  只檢查、不動手（結束碼：必要項目都好＝0，否則 1）
    -Yes    建議安裝的項目一律裝、不逐項詢問（選用項目仍不裝）
  只裝 App 需要的東西；Claude 端的插件（hooks／skills）在工作台「設定 → 插件」裝。
  注意：本檔要存成 UTF-8 含 BOM，否則 Windows PowerShell 5.1 會用系統碼頁讀、中文全壞。
#>
param([switch]$Check, [switch]$Yes)

$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
$Root = Split-Path -Parent $PSScriptRoot
$NodeMin = 22
$LocalBin = Join-Path $env:USERPROFILE '.local\bin'
$Electron = Join-Path $Root 'node_modules\electron\dist\electron.exe'
$LinkName = 'Overworkbench.lnk'
$Icon = Join-Path $Root 'electron\icon\app.ico'
$Results = New-Object System.Collections.ArrayList

function Has($name) { [bool](Get-Command $name -ErrorAction SilentlyContinue) }

function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
  if ((Test-Path $LocalBin) -and ($env:Path -notlike "*$LocalBin*")) { $env:Path += ";$LocalBin" }
}

function Say($mark, $label, $detail) {
  $color = @{ ok = 'Green'; warn = 'Yellow'; bad = 'Red'; info = 'Gray' }[$mark]
  $icon = @{ ok = '[OK]'; warn = '[!!]'; bad = '[XX]'; info = '[..]' }[$mark]
  Write-Host ("  {0} {1}" -f $icon, $label) -ForegroundColor $color -NoNewline
  if ($detail) { Write-Host ("  {0}" -f $detail) -ForegroundColor DarkGray } else { Write-Host '' }
}

# 每項最後的狀態記一筆，結尾印總表；required＝缺了 App 開不起來
function Record($label, $state, $required, $note) {
  [void]$Results.Add([pscustomobject]@{ Label = $label; State = $state; Required = $required; Note = $note })
}

function Ask($question, $default) {
  if ($Check) { return $false }
  if ($Yes) { return $default }
  $hint = if ($default) { 'Y/n' } else { 'y/N' }
  $a = Read-Host ("      {0} ({1})" -f $question, $hint)
  if ([string]::IsNullOrWhiteSpace($a)) { return $default }
  return ($a.Trim() -match '^(y|yes|是|好)$')
}

function Section($title) { Write-Host ''; Write-Host "■ $title" -ForegroundColor Cyan }

# winget 裝套件；沒有 winget 就開官方下載頁讓使用者自己裝
function Install-Winget($id, $url) {
  if (-not (Has winget)) {
    Write-Host '      這台沒有 winget，改開官方下載頁，裝完請重新執行本安裝檔。' -ForegroundColor Yellow
    Start-Process $url
    return
  }
  & winget install -e --id $id --accept-package-agreements --accept-source-agreements
  Refresh-Path
}

function Get-NodeMajor {
  if (-not (Has node)) { return 0 }
  $v = & node --version 2>$null
  if ("$v" -match '^v(\d+)') { return [int]$Matches[1] }
  return 0
}

function Get-ClaudeCmd {
  $c = Get-Command claude -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  $exe = Join-Path $LocalBin 'claude.exe'
  if (Test-Path $exe) { return $exe }
  return $null
}

# 工作台的每個分頁跑一個 AI agent：claude、codex、gemini 至少要有一個（T-002 R13）。Min＝工作台要求的最低版本（claude 不設）。
# 改了要同步：Min ↔ v2/core/agents/<id>/index.js 的 requires.minVersion；Install ↔ v2/web/js/agents-map.js 的 installCmds
$Agents = @(
  [pscustomobject]@{ Cmd = 'claude'; Label = 'Claude Code'; Min = $null;     Install = 'irm https://claude.ai/install.ps1 | iex（或 npm install -g @anthropic-ai/claude-code）' },
  [pscustomobject]@{ Cmd = 'codex';  Label = 'Codex CLI';   Min = '0.170.0'; Install = 'npm install -g @openai/codex（或 powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"）' },
  [pscustomobject]@{ Cmd = 'gemini'; Label = 'Gemini CLI';  Min = '0.68.0';  Install = 'npm install -g @google/gemini-cli' }
)

# codex／gemini 是 npm 的 .cmd shim：只認可直接執行的（Application＝.exe／.cmd，不取 .ps1）
function Get-AgentCmd($name) {
  if ($name -eq 'claude') { return Get-ClaudeCmd }
  $c = Get-Command $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { return $c.Source }
  return $null
}

function Get-AgentVersion($cmd) {
  $out = & $cmd --version 2>$null | Out-String
  if ($out -match '(\d+\.\d+\.\d+)') { return $Matches[1] }
  return $null
}

function Test-Deps {
  if (-not (Test-Path (Join-Path $Root 'node_modules\express'))) { return '沒有 node_modules' }
  if (-not (Test-Path $Electron)) { return '缺 Electron 執行檔' }
  Push-Location $Root
  & node -e "require('@lydell/node-pty')" 2>$null
  $ok = ($LASTEXITCODE -eq 0)
  Pop-Location
  if (-not $ok) { return '終端元件（@lydell/node-pty）載入失敗' }
  return $null
}

function Test-Link($path) {
  if (-not (Test-Path $path)) { return $false }
  $s = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
  # 圖示也要對：舊捷徑用 electron.exe 的圖示，換成 App 圖示（CC-140）
  return ($s.TargetPath -eq $Electron -and $s.Arguments.Contains($Root) -and $s.IconLocation -eq "$Icon,0")
}

function New-Link($path) {
  $s = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
  $s.TargetPath = $Electron
  $s.Arguments = '"' + (Join-Path $Root 'electron\main.js') + '"'
  $s.WorkingDirectory = $Root
  $s.IconLocation = "$Icon,0"
  $s.Save()
}

Write-Host ''
Write-Host '  Overworkbench 安裝檢查' -ForegroundColor White
Write-Host '  （這是從原始碼執行用的；只要使用工作台的話，請到 GitHub Releases 下載 overworkbench-<版本>-win-x64-setup.exe）' -ForegroundColor DarkGray
if ($Check) { Write-Host '  （只檢查模式：不會安裝或修改任何東西）' -ForegroundColor DarkGray }
Refresh-Path

Section '這台電腦'
$os = (Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue)
$arch = $env:PROCESSOR_ARCHITECTURE
Say info ("{0}（{1}）" -f $os.Caption, $os.Version) ("CPU 架構 {0}、PowerShell {1}" -f $arch, $PSVersionTable.PSVersion)
if ($arch -ne 'AMD64' -and $arch -ne 'ARM64') { Say bad '不支援的 CPU 架構' '終端元件只有 x64／ARM64 版'; Record 'CPU 架構' 'bad' $true $arch }
Say info '工作台資料夾' $Root
if (-not (Test-Path (Join-Path $Root 'v2\server\index.js'))) {
  Say bad '找不到工作台程式' '請把整個工作台資料夾放好，再執行裡面的「安裝.cmd」'
  exit 1
}
if (Has winget) { Say ok 'winget' '用來安裝 Node.js／Git' } else { Say warn '沒有 winget' '缺東西時會改開官方下載頁，請手動安裝' }

Section "Node.js（必要，$NodeMin 版以上）"
$major = Get-NodeMajor
if ($major -ge $NodeMin) { Say ok ("Node.js v{0}" -f $major) }
else {
  if ($major -gt 0) { Say bad ("Node.js v{0} 太舊" -f $major) "需要 $NodeMin 以上" } else { Say bad '沒有 Node.js' '工作台的伺服器與相依套件都靠它' }
  if (Ask '要用 winget 安裝 Node.js LTS 嗎？' $true) { Install-Winget 'OpenJS.NodeJS.LTS' 'https://nodejs.org/' ; $major = Get-NodeMajor }
}
if ($major -ge $NodeMin) { Record 'Node.js' 'ok' $true "v$major" } else { Record 'Node.js' 'bad' $true '未安裝或版本太舊' }

Section 'AI agent 命令列（至少一個）'
# 工作台的每個分頁跑一個 AI agent；三家都是選用，但至少要有一個。版本太舊的照列、不算有（工作台不會啟用它）
function Find-Agents {
  $found = @()
  foreach ($a in $Agents) {
    $cmd = Get-AgentCmd $a.Cmd
    if (-not $cmd) { continue }
    $ver = Get-AgentVersion $cmd
    $old = $a.Min -and $ver -and ([version]$ver -lt [version]$a.Min)
    $found += [pscustomobject]@{ Agent = $a; Path = $cmd; Version = $ver; Old = [bool]$old }
  }
  return ,$found
}
$found = Find-Agents
$usable = @($found | Where-Object { -not $_.Old })
if ($usable.Count -eq 0) {
  Say bad '沒有可用的 AI agent' '工作台的每個分頁跑一個 AI agent（Claude Code／Codex CLI／Gemini CLI），至少要裝一個'
  Write-Host '      安裝方式（擇一）：' -ForegroundColor DarkGray
  foreach ($a in $Agents) { Write-Host ("        {0}：{1}" -f $a.Label, $a.Install) -ForegroundColor DarkGray }
  if (Ask '要執行 Claude Code 的官方安裝程式（irm https://claude.ai/install.ps1 | iex）嗎？' $true) {
    & powershell -NoProfile -ExecutionPolicy Bypass -Command 'irm https://claude.ai/install.ps1 | iex'
    Refresh-Path
    $found = Find-Agents
    $usable = @($found | Where-Object { -not $_.Old })
  }
}
foreach ($a in $Agents) {
  $f = @($found | Where-Object { $_.Agent.Cmd -eq $a.Cmd })[0]
  if (-not $f) { Say info ("{0} 沒有（選用）" -f $a.Cmd); Record $a.Label 'warn' $false '沒有'; continue }
  $v = if ($f.Version) { $f.Version } else { '版本不明' }
  if ($f.Old) { Say warn ("{0} {1} 太舊" -f $a.Cmd, $v) ("工作台需要 {0} 以上：{1}" -f $a.Min, $f.Path); Record $a.Label 'warn' $false ("{0}（需要 {1} 以上）" -f $v, $a.Min) }
  else { Say ok ("{0} {1}" -f $a.Cmd, $v) $f.Path; Record $a.Label 'ok' $false $v }
}
if ($usable.Count -gt 0) { Record 'AI agent（至少一個）' 'ok' $true (($usable | ForEach-Object { $_.Agent.Cmd }) -join '、') }
else { Record 'AI agent（至少一個）' 'bad' $true '至少要裝一個：Claude Code、Codex CLI 或 Gemini CLI（安裝方式見上方）' }

$claude = Get-ClaudeCmd
if ($claude) {
  # 官方安裝程式放在 ~/.local/bin，沒進 PATH 時新開的終端找不到
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (($claude -like "$LocalBin*") -and ("$userPath" -notlike "*$LocalBin*")) {
    Say warn 'claude 所在資料夾不在 PATH' $LocalBin
    if (Ask '要把它加進使用者 PATH 嗎？' $true) {
      [Environment]::SetEnvironmentVariable('Path', ("$userPath".TrimEnd(';') + ";$LocalBin"), 'User')
      Say ok '已加入 PATH' '新開的終端才會生效'
    }
  }
}

# Claude 登入：只在有 claude 時檢查（有 claude 才算必要）；沒有 claude 時略過、不算缺。codex／gemini 的登入在工作台「設定 → Agent」處理
Section 'Claude 登入'
if ($claude) {
  $loggedIn = $false
  try { $loggedIn = [bool]((& $claude auth status 2>$null | Out-String | ConvertFrom-Json).loggedIn) } catch { }
  if ($loggedIn) { Say ok '已登入' }
  else {
    Say bad '尚未登入' '沒登入的話，Claude Code 的分頁一開就會要你登入'
    if (Ask '要現在登入嗎？（會開瀏覽器）' $true) {
      & $claude auth login
      try { $loggedIn = [bool]((& $claude auth status 2>$null | Out-String | ConvertFrom-Json).loggedIn) } catch { }
      if ($loggedIn) { Say ok '登入完成' }
    }
  }
  if ($loggedIn) { Record 'Claude 登入' 'ok' $true '' } else { Record 'Claude 登入' 'bad' $true '之後可在終端執行 claude auth login' }
} else { Say info '略過' '沒有 claude（不影響其他 agent）' }

Section 'Git for Windows（選用）'
if (Has git) {
  Say ok ((& git --version) -replace '^git version ', 'Git ')
  Record 'Git' 'ok' $false ''
} else {
  Say warn '沒有 Git' '不裝也能用；缺的是「開發流程」插件（整理未 push、commit 類 skill）、檢查更新、Claude 的 Bash 工具'
  if (Ask '要用 winget 安裝 Git 嗎？' $false) { Install-Winget 'Git.Git' 'https://git-scm.com/download/win' }
  if (Has git) { Record 'Git' 'ok' $false '' } else { Record 'Git' 'warn' $false '未安裝（選用）' }
}

Section '工作台相依套件（必要）'
if ($major -lt $NodeMin) { Say info '略過' '先裝好 Node.js'; Record '相依套件' 'bad' $true '等 Node.js' }
else {
  $why = Test-Deps
  if (-not $why) { Say ok '已安裝' 'Electron、終端元件都能載入' }
  else {
    Say bad $why
    if (Ask '要執行 npm ci 安裝嗎？（約 1–3 分鐘，會下載 Electron）' $true) {
      Push-Location $Root
      if (Test-Path 'package-lock.json') { & npm.cmd ci } else { & npm.cmd install }
      # electron 套件沒有 postinstall，npm 不會下載執行檔；捷徑直接指向 electron.exe，也不會觸發它首次執行時的自動下載
      if (($LASTEXITCODE -eq 0) -and (Test-Path 'node_modules\electron\install.js')) { & node 'node_modules\electron\install.js' }
      Pop-Location
      $why = Test-Deps
      if ($why) { Say bad $why '請看上方 npm 的錯誤訊息' } else { Say ok '安裝完成' }
    }
  }
  if ($why) { Record '相依套件' 'bad' $true $why } else { Record '相依套件' 'ok' $true '' }
}

Section '桌面捷徑'
$links = @((Join-Path ([Environment]::GetFolderPath('Desktop')) $LinkName), (Join-Path $Root $LinkName))
if (-not (Test-Path $Electron)) { Say info '略過' '相依套件裝好才建得了'; Record '捷徑' 'warn' $false '等相依套件' }
else {
  $stale = @($links | Where-Object { -not (Test-Link $_) })
  if ($stale.Count -eq 0) { Say ok '捷徑正常' }
  else {
    Say warn '捷徑不存在、指到別的資料夾或圖示是舊的' (($stale | ForEach-Object { Split-Path -Leaf (Split-Path -Parent $_) }) -join '、')
    if (Ask '要建立／更新捷徑嗎？' $true) {
      foreach ($l in $stale) {
        try { New-Link $l } catch { Say bad '建立失敗' ("{0}：{1}" -f $l, $_.Exception.Message) }
      }
      $stale = @($links | Where-Object { -not (Test-Link $_) })
      foreach ($l in $stale) {
        if (Test-Path $l) { $t = (New-Object -ComObject WScript.Shell).CreateShortcut($l); Say warn '捷徑已存在但內容不符' ("{0} → {1} {2}" -f $l, $t.TargetPath, $t.Arguments) }
      }
    }
  }
  if ($stale.Count -eq 0) { Record '捷徑' 'ok' $false '' } else { Record '捷徑' 'warn' $false '可改用 npm run electron 或 node bin/cc.js' }
}

Section '總結'
foreach ($r in $Results) {
  $tag = if ($r.Required) { '' } else { '（選用）' }
  Say $r.State ($r.Label + $tag) $r.Note
}
$missing = @($Results | Where-Object { $_.Required -and $_.State -ne 'ok' })
Write-Host ''
if ($missing.Count -eq 0) {
  Write-Host '  必要項目都齊了。開工作台後到「設定 → 插件」挑要的插件（接續與待辦、知識庫…），有 Claude 端的再按「安裝」。' -ForegroundColor Green
  if (-not $Check -and (Ask '要現在開啟工作台嗎？' $true)) {
    Start-Process -FilePath $Electron -ArgumentList ('"' + (Join-Path $Root 'electron\main.js') + '"') -WorkingDirectory $Root
  }
  exit 0
}
Write-Host ('  還缺：{0}。處理完再執行一次「安裝.cmd」（已好的項目會自動略過）。' -f (($missing | ForEach-Object { $_.Label }) -join '、')) -ForegroundColor Yellow
exit 1
