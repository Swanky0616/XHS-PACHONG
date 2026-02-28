@echo off
setlocal
cd /d "%~dp0"

echo [1/4] Checking Node.js...
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Please install Node.js first.
  pause
  exit /b 1
)

echo [2/4] Ensuring dependencies...
if not exist "node_modules" (
  call npm install
  if errorlevel 1 (
    echo npm install failed.
    pause
    exit /b 1
  )
)

echo [3/4] Stopping old server on port 3050 if exists...
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":3050" ^| findstr "LISTENING"') do (
  taskkill /F /PID %%p >nul 2>nul
)

echo [4/4] Starting app and opening browser...
start "XHS-H5-Server" /min cmd /c "cd /d "%~dp0" && node server.js"
timeout /t 2 >nul
start "" "http://localhost:3050"

echo Done. Keep this window closable. Server runs in background window.
exit /b 0
