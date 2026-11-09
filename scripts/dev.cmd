@echo off
rem 开发入口（双击或命令行）：dev.cmd [web^|engine^|desktop^|install]
rem 本文件不能带 UTF-8 BOM（cmd 会把 BOM 当命令）。
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0dev.ps1" %*
