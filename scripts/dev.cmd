@echo off
rem Dev entry: dev.cmd [target] -- targets come from scripts\console\processes.json
rem (single source of truth, shared with the dev console). "dev.cmd list" shows all.
rem RULE: ASCII only, CRLF line endings, no UTF-8 BOM. cmd.exe reads .cmd in the OEM
rem code page where a byte from 0x81 up swallows the next one, so non-ASCII text with
rem LF endings eats the line break and runs part of the comment as a command.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0dev.ps1" %*
