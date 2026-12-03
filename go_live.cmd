@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\go_live.ps1" %*
exit /b %ERRORLEVEL%
