@echo off
rem English install helper for Windows. Kurulum.cmd is the Turkish equivalent.
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 22 or newer first.
  pause
  exit /b 1
)

set "NODE_MAJOR="
for /f "tokens=1 delims=v." %%V in ('node --version 2^>nul') do set "NODE_MAJOR=%%V"
if not defined NODE_MAJOR (
  echo Could not read the Node.js version.
  pause
  exit /b 1
)
if %NODE_MAJOR% LSS 22 (
  echo Node.js 22 or newer is required. Found version:
  node --version
  pause
  exit /b 1
)

if not exist package-lock.json (
  echo package-lock.json was not found. The installation files are incomplete.
  pause
  exit /b 1
)

echo Node.js:
node --version
echo Installing MCP dependencies...
call npm ci
if errorlevel 1 (
  echo Installation did not finish. Check your internet connection and the npm error message.
  pause
  exit /b 1
)

echo Installation finished. Follow the client setup steps in docs\client-setup.md.
pause
exit /b 0
