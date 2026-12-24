@echo off
title HayyanDrop — Local Offline Transfer Hub
cd /d "%~dp0"

if not exist "server\dist\index.js" (
  echo [HayyanDrop] Building server and client for first launch...
  call npm run build
  if errorlevel 1 (
    echo [HayyanDrop] Build gagal. Pastikan npm install sudah selesai.
    pause
    exit /b 1
  )
)

start "" "http://localhost:4747"
node server\dist\index.js
pause
