@echo off
setlocal EnableExtensions
title ChipCAD launcher
cd /d "%~dp0"
set "URL=http://127.0.0.1:7843"

rem --- Is ChipCAD already running on port 7843? ---
call :health
if not errorlevel 1 goto open

if not exist "%~dp0chipcad.exe" (
  echo Could not find chipcad.exe next to Start-ChipCAD.bat.
  echo Make sure you extracted the whole ChipCAD folder from the zip first.
  pause
  exit /b 1
)

rem --- Start chipcad.exe minimized, serving the web folder next to it ---
start "ChipCAD" /min "%~dp0chipcad.exe" --web-dir "%~dp0web" --no-open

rem --- Wait up to 5 seconds (10 x 500 ms) for the server ---
for /l %%i in (1,1,10) do (
  call :health
  if not errorlevel 1 goto open
  powershell -NoProfile -Command "Start-Sleep -Milliseconds 500" >nul 2>&1
)

:open
rem --- Prefer Chrome, then Brave, then Edge; otherwise the default browser ---
set "BROWSER="
for %%P in (
  "%ProgramFiles%\Google\Chrome\Application\chrome.exe"
  "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
  "%LocalAppData%\Google\Chrome\Application\chrome.exe"
  "%ProgramFiles%\BraveSoftware\Brave-Browser\Application\brave.exe"
  "%ProgramFiles(x86)%\BraveSoftware\Brave-Browser\Application\brave.exe"
  "%LocalAppData%\BraveSoftware\Brave-Browser\Application\brave.exe"
  "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
  "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
  "%LocalAppData%\Microsoft\Edge\Application\msedge.exe"
) do if not defined BROWSER if exist "%%~P" set "BROWSER=%%~P"

if defined BROWSER (
  start "" "%BROWSER%" "%URL%"
) else (
  start "" "%URL%"
)
exit /b 0

:health
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $r = Invoke-WebRequest -Uri '%URL%/api/health' -UseBasicParsing -TimeoutSec 1; if ($r.StatusCode -eq 200) { exit 0 } } catch {}; exit 1" >nul 2>&1
exit /b %errorlevel%
