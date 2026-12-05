@echo off
rem Browser-only mode: run the console backend in THIS window and open the panel
rem in the default browser. No Electron shell, no extra window.
rem
rem Use this when the shell is not packed yet, or when you want the backend logs
rem visible in a terminal. Closing the panel exits the backend after ~3 seconds.
rem
rem Keep this file ASCII-only and WITHOUT a UTF-8 BOM.
setlocal
cd /d "%~dp0..\.."

where node >nul 2>nul
if errorlevel 1 goto :nonode

title HUST exam console  -  browser mode
node scripts\console\server.ts --open
if errorlevel 1 goto :failed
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
echo       Log: server.log under the console data dir
echo       Port 5740 may already be in use by another instance.
echo.
pause
exit /b 1
