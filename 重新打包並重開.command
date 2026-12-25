#!/bin/bash
# macOS：雙擊＝完全關閉打包版工作台 → 用目前工作目錄重新打包（不 git pull）→ 重新開啟。實際邏輯在 tools/relaunch.mjs
# 背景執行，進度寫在 ~/.claude/cc-client/relaunch.log；參數 --no-build 只重開、--dry-run 只印步驟
cd "$(dirname "$0")" || exit 1
node tools/relaunch.mjs "$@"
