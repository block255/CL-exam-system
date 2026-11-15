@echo off
rem 开发控制台（桌面形态）。双击本文件即可：
rem   1. 在当前窗口跑控制台后端（日志直接打在这个窗口里，Ctrl+C 就停）
rem   2. 后端起来后自己开一个无边框应用窗口
rem
rem 就一个进程、一个窗口，没有隐藏窗口、没有后台常驻——关掉这个窗口就全停了。
rem 浏览器形态等价于直接打开 http://127.0.0.1:5740（此时可以不加 --open）。
rem 注意：本文件不能带 UTF-8 BOM（cmd 会把 BOM 当命令）。

cd /d "%~dp0..\.."
title HUST 考试系统 · 开发控制台
node scripts\console\server.ts --open

rem 出错时别一闪而过
echo.
echo 控制台已退出（code %ERRORLEVEL%）
pause
