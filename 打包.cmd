@echo off
rem Pack the workbench into dist\win-unpacked\overworkbench.exe (double-click). Real logic: tools\pack.mjs
chcp 65001 >nul
cd /d "%~dp0"
node tools\pack.mjs %*
echo.
pause
