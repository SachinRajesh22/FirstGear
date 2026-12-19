@echo off
if exist D:\firstgear\pgdata\postmaster.pid del D:\firstgear\pgdata\postmaster.pid
start "pg" /min cmd /c "cd /d D:\firstgear\server && node node_modules\tsx\dist\cli.mjs src\pgserver.ts"
timeout /t 15 /nobreak >nul
start "api" /min cmd /c "cd /d D:\firstgear\server && node node_modules\tsx\dist\cli.mjs src\index.ts"
start "web" /min cmd /c "cd /d D:\firstgear\client && node node_modules\vite\bin\vite.js --port 5180 --strictPort"

