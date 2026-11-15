@echo off
rem Dev console launcher (double-click).
rem
rem Behaviour:
rem   - this console window runs the backend in the FOREGROUND (logs are visible here)
rem   - the backend opens a borderless Edge window pointing at itself
rem   - closing that Edge window makes the backend exit after ~15s,
rem     and then this console window closes itself
rem   - Ctrl+C here also stops everything
rem
rem Keep this file ASCII-only and WITHOUT a UTF-8 BOM:
rem Chinese comments in a .cmd are read as GBK and can break cmd parsing.
setlocal
cd /d "%~dp0..\.."

where node >nul 2>nul
if errorlevel 1 goto :nonode

title HUST exam console  -  close this window to stop everything
node scripts\console\server.ts --open
if errorlevel 1 goto :failed

rem Normal exit (panel closed / Ctrl+C): just go away, no extra keypress needed
exit /b 0

:nonode
echo.
echo   [X] Node.js not found in PATH.
echo       The console backend is a Node program; install Node.js 22+ first.
echo       (The exam system itself does NOT need Node on student machines.)
echo.
pause
exit /b 1

:failed
echo.
echo   [X] Console backend exited with an error (see above).
echo       Log: _cache\console\server.log
echo       Port 5740 may already be in use by another instance.
echo.
pause
exit /b 1
