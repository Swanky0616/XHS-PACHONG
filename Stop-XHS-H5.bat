@echo off
setlocal
cd /d "%~dp0"

echo Stopping server on port 3050...
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":3050" ^| findstr "LISTENING"') do (
  taskkill /F /PID %%p >nul 2>nul
)

echo Done.
exit /b 0
