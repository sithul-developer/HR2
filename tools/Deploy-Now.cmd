@echo off
setlocal
cd /d "%~dp0.."
node tools\auto-deploy.js --once
if errorlevel 1 pause
endlocal
