@echo off
setlocal
cd /d "%~dp0.."
echo Auto-deploy watch mode - close this window or press Ctrl+C to stop.
node tools\auto-deploy.js
pause
endlocal
