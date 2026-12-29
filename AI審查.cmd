@echo off
rem Local AI review of a PR with your own claude login (double-click; optional, not a required check). Real logic: tools\ai-review.mjs
chcp 65001 >nul
cd /d "%~dp0"
node tools\ai-review.mjs %*
echo.
pause
