@echo off
rem 开发控制台 —— 桌面形态（无边框应用窗口）。浏览器形态就是直接打开同一个地址。
rem 后端没在跑就先拉起来（隐藏窗口，不占这个 cmd），已经在跑就直接开。
rem 注意：本文件不能带 UTF-8 BOM（cmd 会把 BOM 当命令）。

cd /d "%~dp0..\.."

powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Invoke-WebRequest 'http://127.0.0.1:5740/api/state' -TimeoutSec 1 -UseBasicParsing | Out-Null; exit 0 } catch { Start-Process -FilePath 'node.exe' -ArgumentList 'scripts\console\server.ts' -WorkingDirectory (Get-Location) -WindowStyle Hidden; exit 1 }"
if errorlevel 1 timeout /t 2 >nul

rem Edge 的 --app 会开一个没有地址栏和标签页的窗口，看起来就是个独立应用
start "" msedge --app=http://127.0.0.1:5740
