@echo off
title QA-stol
cd /d "%~dp0"

echo ============================================================
echo   QA-stol (qa-service) - launcher for Windows
echo ============================================================
echo.

echo [1/6] Checking Node.js...
node -v >nul 2>&1
if errorlevel 1 (
  echo   [X] Node.js not found. Install v24+ from https://nodejs.org then run again.
  pause
  exit /b 1
)
for /f %%v in ('node -v') do echo   [OK] Node %%v

echo [2/6] Checking Docker...
docker ps >nul 2>&1
if errorlevel 1 (
  echo   [X] Docker is not running. Open Docker Desktop, wait for "Running", then run again.
  echo       Download: https://docker.com/products/docker-desktop
  pause
  exit /b 1
)
echo   [OK] Docker is running

echo [3/6] Starting MongoDB (Docker)...
docker start qa-mongo-local >nul 2>&1 || docker run -d --name qa-mongo-local -p 27077:27017 mongo:7 >nul
echo   [OK] MongoDB on port 27077

echo [4/6] Installing dependencies (first run takes a few minutes)...
call npm install
if errorlevel 1 ( echo   [X] npm install failed & pause & exit /b 1 )
call npm run install:browsers --workspace @qa/e2e

echo [5/6] Building panel...
call npm run build --workspace @qa/panel

echo [6/6] Starting QA-stol...
echo.
echo ============================================================
echo   When you see a line about port 8091 - open in browser:
echo   http://127.0.0.1:8091
echo   Keep this window open (closing it stops the server).
echo ============================================================
echo.
cd packages\control
set PORT=8091
set QA_MONGO_URI=mongodb://127.0.0.1:27077
set QA_E2E_DIR=../e2e
set QA_PANEL_DIR=../panel/dist
npx tsx src/server.ts
pause
