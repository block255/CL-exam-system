@echo off
rem Dev console launcher (double-click friendly).
rem
rem This just starts the packed desktop shell (console-shell\src -> D:\hust-exam-run\console).
rem The shell lives OUTSIDE the workspace on purpose: the workspace ACL kills Chromium
rem at startup (0x80000003, before any main-process code runs).
rem
rem Browser-only mode is scripts\console\start-web.cmd (no shell, no window).
rem Keep this file ASCII-only and WITHOUT a UTF-8 BOM.
setlocal
rem Dev-machine default (green dir lives outside the workspace); override with HUST_EXAM_RUN.
set "RUN=%HUST_EXAM_RUN%"
if "%RUN%"=="" set "RUN=D:\hust-exam-run"
set "EXE=%RUN%\console\runtime\HUST-Exam-Console.exe"
if not exist "%EXE%" goto :nopack
start "" "%EXE%" "%RUN%\console\app"
exit /b 0

:nopack
echo.
echo   [X] Console shell is not packed yet.
echo       Run this once:
echo         powershell -ExecutionPolicy Bypass -File scripts\pack_console.ps1
echo.
pause
exit /b 1
