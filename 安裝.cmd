@echo off
rem overworkbench installer: double-click to check this PC and install what is missing.
rem Real logic is in tools\install.ps1 (pass -Check to only report).
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\install.ps1" %*
echo.
pause
