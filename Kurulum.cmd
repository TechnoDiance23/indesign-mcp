@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js bulunamadi. Once Node.js 22 veya ustunu kurun.
  pause
  exit /b 1
)

set "NODE_MAJOR="
for /f "tokens=1 delims=v." %%V in ('node --version 2^>nul') do set "NODE_MAJOR=%%V"
if not defined NODE_MAJOR (
  echo Node.js surumu okunamadi.
  pause
  exit /b 1
)
if %NODE_MAJOR% LSS 22 (
  echo Node.js 22 veya ustu gerekli. Bulunan surum:
  node --version
  pause
  exit /b 1
)

if not exist package-lock.json (
  echo package-lock.json bulunamadi. Kurulum dosyalari eksik.
  pause
  exit /b 1
)

echo Node.js:
node --version
echo MCP bagimliliklari yukleniyor...
call npm ci
if errorlevel 1 (
  echo Kurulum tamamlanamadi. Internet baglantisini ve npm hata mesajini kontrol edin.
  pause
  exit /b 1
)

echo Kurulum tamamlandi. docs\client-setup.tr.md dosyasindaki istemci kurulum adimlarini izleyin.
pause
exit /b 0
