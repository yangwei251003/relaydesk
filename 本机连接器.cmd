@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
if not exist "dist\index.html" (
  echo Please run npm ci and npm run build before starting Relaydesk.
  pause
  exit /b 1
)
node.exe --use-env-proxy scripts\launch.mjs client
if errorlevel 1 pause
endlocal
