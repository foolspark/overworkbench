#!/bin/bash
# macOS：雙擊打包成 dist/mac-<arch>/overworkbench.app。實際邏輯在 tools/pack.mjs
cd "$(dirname "$0")" || exit 1
node tools/pack.mjs "$@"
status=$?
echo
read -n 1 -s -r -p "按任意鍵關閉…"
echo
# Terminal.app 預設不會在腳本結束後關視窗：腳本結束後請它關掉自己這一個視窗（用 tty 認視窗，不會誤關別的）
if [ "$TERM_PROGRAM" = "Apple_Terminal" ] && [ -n "$(tty 2>/dev/null)" ]; then
  T=$(tty)
  ( sleep 0.5; osascript -e "tell application \"Terminal\" to close (every window whose tty of selected tab is \"$T\")" >/dev/null 2>&1 ) &
  disown
fi
exit $status
