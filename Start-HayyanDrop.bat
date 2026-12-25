@echo off
title HayyanDrop
cd /d "%~dp0"

if not exist "server\dist\index.js" goto :build
if not exist "client\dist\index.html" goto :build
goto :launch

:build
echo [HayyanDrop] Building server dan client...
call npm run build
if errorlevel 1 (
  echo [HayyanDrop] Build gagal. Pastikan npm install sudah selesai.
  pause
  exit /b 1
)

:launch
start "" "http://localhost:4747"
node server\dist\index.js
pause
