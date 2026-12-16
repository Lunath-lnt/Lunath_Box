@echo off
start "" msedge.exe --new-window about:blank
timeout /t 2 /nobreak >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0open-ext.ps1"
if errorlevel 1 (
  start "" chrome.exe --new-window about:blank
  timeout /t 2 /nobreak >nul
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0open-ext.ps1"
)
