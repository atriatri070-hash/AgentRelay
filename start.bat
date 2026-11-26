@echo off
setlocal
title AgentRelay Control Tower
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [AgentRelay] ERROR: Node.js not found in PATH.
  if /i not "%~1"=="--check" pause
  exit /b 1
)

where npm.cmd >nul 2>nul
if errorlevel 1 (
  echo [AgentRelay] ERROR: npm was not found. Install Node.js 24 LTS with npm.
  if /i not "%~1"=="--check" pause
  exit /b 1
)

if not exist "node_modules\.package-lock.json" goto :INSTALL
goto :CHECK_BUILD

:INSTALL
echo [AgentRelay] Installing workspace dependencies...
call npm ci
if errorlevel 1 (
  echo [AgentRelay] Dependency installation failed. Check npm registry access and run npm ci again.
  if /i not "%~1"=="--check" pause
  exit /b 1
)

:CHECK_BUILD
if /i "%~1"=="--check" goto :DO_BUILD
if not exist "packages\server\dist\index.js" goto :DO_BUILD
if not exist "packages\web\dist\index.html" goto :DO_BUILD
if not exist "packages\mcp\dist\wait-handoff.js" goto :DO_BUILD
goto :START_SERVER

:DO_BUILD
echo [AgentRelay] Building project for first run...
call npm run build
if errorlevel 1 (
  echo [AgentRelay] Build failed. See error above.
  if /i not "%~1"=="--check" pause
  exit /b 1
)
if /i "%~1"=="--check" exit /b 0

:START_SERVER
echo [AgentRelay] Starting server on http://127.0.0.1:4789 ...
echo [AgentRelay] Keep this window open while using AgentRelay.
start "" /b cmd /c "timeout /t 2 /nobreak >nul && start http://127.0.0.1:4789"
node "packages\server\dist\index.js"
echo.
echo [AgentRelay] Server stopped (exit code: %errorlevel%).
pause
