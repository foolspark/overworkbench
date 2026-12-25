// v2/core/spec/slice-guard.js — 切片子代理 cc-slice 的 PreToolUse 守門（agent.js 掛在 frontmatter hooks，只在子代理執行時生效）。
// 為什麼：T-033 派工卡寫了「timeout: 600000、不用 sleep 輪詢、不准 checkout」，子代理照樣違反——指令沒帶 timeout 撞 120 秒被移到背景，
// 子代理等不到背景通知就改用 sleep 迴圈，S2 空等 9 分；S4 拿掉平台 skip 跑測試撞兩次 300 秒逾時；S2 用 git checkout 還原檔案。文字規則擋不住，改由這支機械強制。
// 規則：沒帶或小於 600000 的 timeout 自動補成 600000（不擋、不多一輪）；背景執行、sleep／until 輪詢、git stash／checkout／reset／restore、跑 python、拿掉測試 skip、
// 用 heredoc／node -e 把含反斜線的內容寫進程式檔、碰系統 Temp 一律擋下並回原因（CC-130：吃反斜線 26 份 spec、暫存 13 份，memory 與派工卡寫了照樣踩）。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SLICE_TIMEOUT = 600000;

// 程式檔副檔名（md／txt 不算：反斜線被吃掉不會讓它壞掉）
const CODE_EXT = String.raw`\.(?:[cm]?[jt]sx?|json|cs|ps1|psm1|sh|py|css|html?|ya?ml|uss|uxml|shader|java|go|rs)\b`;
const SCRIPT_HEREDOC = /<<-?\s*(['"]?)[A-Za-z_]\w*\1|@['"]\s*\n/; // bash heredoc、PowerShell here-string
const NODE_EVAL = /\bnode(?:\.exe)?\s+(?:-e|--eval|-p|--print)\b/;
const WRITE_REDIRECT = new RegExp(String.raw`(?:>>?|\btee\b(?:\s+-a)?|\b(?:Set-Content|Add-Content|Out-File)\b[^|;\n]*?)\s*["']?[^\s"'|;&<>]*` + CODE_EXT);
const WRITE_CALL = /\b(?:write|append)File(?:Sync)?\b|\bcreateWriteStream\b/;

/** 用 heredoc／here-string／node -e 把含反斜線的內容寫進程式檔：shell 與字串常值會吃掉或展開反斜線，寫出壞掉的正規式與 \n */
export function backslashScript(c) {
  if (!c.includes('\\') || !(SCRIPT_HEREDOC.test(c) || NODE_EVAL.test(c))) return false;
  return WRITE_REDIRECT.test(c) || (WRITE_CALL.test(c) && new RegExp(CODE_EXT).test(c));
}

/** 碰系統 Temp：子代理的沙箱常擋系統 Temp，各片也各放各的，收尾找不到 */
export function systemTemp(c) {
  return /(^|[\s"'=(>:])\/tmp(\/|\b)|\$\{?(?:TMPDIR|TEMP|TMP)\b|%TE?MP%|\$env:TE?MP\b|AppData[\\/]+Local[\\/]+Temp\b|\bmktemp\b|GetTempPath\b|New-TemporaryFile\b/i.test(c)
    || (NODE_EVAL.test(c) && /\bos\.tmpdir\(|\btmpdir\(\)/.test(c));
}

const DENY = [
  [(i) => i.run_in_background === true, '子代理不能用 run_in_background：子代理等不到背景通知，只會變成輪詢空等。改在前景跑（timeout 會自動補成 600000）。'],
  [(i) => /(^|[\s;&|(])(sleep\s+\d|Start-Sleep\b)|(^|[\s;&|])until\s+[^;\n]*;\s*do\b/.test(i.command || ''), '不准 sleep／until 輪詢等結果：長指令直接在前景跑到結束（timeout 600000）。之前被移到背景的指令不要等，直接在前景重跑一次。'],
  [(i) => /\bgit\s+(?:-C\s+(?:"[^"]*"|\S+)\s+)?(stash|checkout|reset|restore)\b/.test(i.command || ''), '派工卡規定不准 git stash／checkout／reset／restore（同一個 repo 常有別的對話在改，會一起被還原）。改壞的檔用 Edit 改回；真的要還原就交回主對話。'],
  [(i) => /(^|[;&|(`]\s*|\$\(\s*)(python3?|py)(\.exe)?(\s|$)/m.test(i.command || ''), '不准跑 python／python3／py：這台的 python 是商店空殼或會等 stdin，卡到 600 秒逾時（T-023 S5 的 python - 空等 10 分）。改用 node -e 或 node 腳本。'],
  [(i) => /\bSKIP\s*=\s*false\b|\bskip\s*:\s*false\b/.test(i.command || ''), '不准拿掉測試的 skip 硬跑：平台相依的測試在這台機器本來就跑不了（T-033 撞兩次 300 秒逾時）。照 skip 結果標「待 CI 驗」寫進切片 JSON 的 watch，交給發布流程的 macOS 測試。'],
  [(i) => backslashScript(i.command || ''), '不准用 heredoc／here-string／node -e 把含反斜線的內容寫進程式檔：shell 與字串常值會吃掉或展開反斜線（\\d 變 d、\\n 變真的換行），引號 heredoc 也不保險。改用 Write 整檔寫或 Edit 改；Edit 的 old_string 對不上時多半是檔案用 CRLF，先讀檔確認換行，用 Edit 縮小比對範圍，不要改回腳本取代。'],
  [(i) => systemTemp(i.command || ''), '不准用系統 Temp（/tmp、%TEMP%、$env:TEMP、mktemp、os.tmpdir()）：子代理的沙箱常擋，收尾也找不到。暫存檔一律放 repo 的 .git/cc-tmp/<切片編號>/（不會被 commit），用完刪掉。'],
];

/** 輸入：hook 的 stdin 物件；回傳：要印到 stdout 的物件，null＝放行不改 */
export function decide(hook) {
  if (!/^(Bash|PowerShell)$/.test(hook?.tool_name || '')) return null;
  const input = hook.tool_input || {};
  for (const [hit, reason] of DENY) {
    if (hit(input)) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `［切片守門］${reason}` } };
  }
  if (!(Number(input.timeout) >= SLICE_TIMEOUT)) {
    // 只改輸入、不給 permissionDecision：權限照原本的流程判
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { ...input, timeout: SLICE_TIMEOUT } } };
  }
  return null;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  let hook = null;
  try { hook = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { /* 讀不到就放行，不擋子代理 */ }
  const out = decide(hook);
  if (out) process.stdout.write(JSON.stringify(out));
}
