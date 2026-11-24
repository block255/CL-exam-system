# ⚠️ 本文件必须以 UTF-8 BOM 保存
#
# 打「控制台」绿色目录（**包态**：壳 + 后端 + 页面 + 运行时）：
#
#   <OutDir>\
#   ├─ runtime\             Electron 运行时（electron.exe 已改名 HUST-Exam-Console.exe）
#   ├─ app\                 main.cjs + server\（server.mjs / 页面 / 进程清单）
#   ├─ start-console.cmd    双击入口
#   └─ HUST 开发控制台.lnk   快捷方式（-NoShortcut 时跳过）
#
# ★ **打出来的一律是包态**：后端看"旁边有没有 scripts\console"来判定（`server.ts` 的 BUNDLED），
#   于是它读 `processes.bundle.json`，要求 `<OutDir>` 的上一级有 `client\` 与 `server\`。
#   要在仓库里开发调试，用 `scripts\console\start-web.cmd`（6 张卡 + 测试数据），别打成绿色目录。
#
# **为什么必须放工作区外**：工作区根有 `Everyone:(CI)(DENY)(DC)`，Chromium 在初始化阶段就以
# `0x80000003` 崩掉，连主进程代码都跑不到（探针实测：区内无日志、区外 3.1 秒正常起落）。
# 所以运行时与应用都放区外，仓库里只留源码与本脚本。
#
#   powershell -ExecutionPolicy Bypass -File scripts\pack_console.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\pack_console.ps1 -SkipRuntime    # 只更新 app
#   powershell -ExecutionPolicy Bypass -File scripts\pack_console.ps1 -NoShortcut     # 不生成 .lnk

param(
  [string]$OutDir = '',
  [switch]$SkipRuntime,
  [switch]$NoShortcut
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')

$repo = Split-Path -Parent $PSScriptRoot
# 开发机默认值（绿色目录在工作区外）；换机器用 $env:HUST_EXAM_RUN 或 -OutDir 指定
$runRoot = if ($env:HUST_EXAM_RUN) { $env:HUST_EXAM_RUN } else { 'D:\Hust-CL-Exam-System\run' }
if ($OutDir -eq '') { $OutDir = Join-Path $runRoot 'console' }

function Step([string]$text) { Write-Host "`n[pack] $text" -ForegroundColor Cyan }

$appDir = Join-Path $OutDir 'app'
$runtimeDir = Join-Path $OutDir 'runtime'
$exe = Join-Path $runtimeDir 'HUST-Exam-Console.exe'

# 壳在跑的时候文件被占用，拷不进去 —— 先说清楚再退出
if (Get-Process -Name 'HUST-Exam-Console' -ErrorAction SilentlyContinue) {
  throw '控制台壳正在运行，先关掉它再打包。'
}

# ── 1. 构建壳 ──────────────────────────────────────────
Step '构建壳（esbuild → console-shell\dist\main.cjs）'
& pnpm.cmd --filter '@hust-exam/console-shell' run build
if ($LASTEXITCODE -ne 0) { throw 'console-shell 构建失败' }

$built = Join-Path $repo 'console-shell\dist\main.cjs'
if (-not (Test-Path $built)) { throw "构建产物不存在：$built" }

# ── 2. 应用文件 ────────────────────────────────────────
Step '拷应用产物'
New-Item -ItemType Directory -Force -Path $appDir | Out-Null
Copy-Item $built (Join-Path $appDir 'main.cjs') -Force

$enc = New-Object System.Text.UTF8Encoding($false)
$appPkg = [pscustomobject]@{ name = 'hust-exam-console'; version = '0.1.0'; main = 'main.cjs' } | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $appDir 'package.json'), $appPkg, $enc)

# 控制台后端：esbuild 打成单文件，随包走 —— 别人的机器上既没有这个仓库，也不一定有系统 Node。
# 壳用 Electron 自带的 Node 跑它（ELECTRON_RUN_AS_NODE），见 console-shell\src\backend.ts。
Step '打包控制台后端（esbuild → app\server\server.mjs）'
$esbuild = Join-Path $repo 'node_modules\.bin\esbuild.cmd'
if (-not (Test-Path $esbuild)) { throw "找不到 esbuild：$esbuild（先跑 scripts\dev.cmd install）" }
$serverDir = Join-Path $appDir 'server'
New-Item -ItemType Directory -Force -Path $serverDir | Out-Null
# 先打到区内再拷：这个环境里外部进程只能写工作区
$bundleDir = Join-Path $repo '_cache\console-server'
New-Item -ItemType Directory -Force -Path $bundleDir | Out-Null
$bundleOut = Join-Path $bundleDir 'server.mjs'
# ws 是 CommonJS，直接 bundle 进 ESM 会在运行时报 Dynamic require of "events" is not supported"，
# 所以当外置依赖：esbuild 不打包它，改由包内的 node_modules\ws 提供（ESM 能正常解析）。
& $esbuild @(
  (Join-Path $repo 'scripts\console\server.ts'),
  '--bundle', '--platform=node', '--format=esm', '--target=node22', '--external:ws',
  "--outfile=$bundleOut"
)
if (-not (Test-Path $bundleOut)) { throw "打包产物不存在：$bundleOut" }
Copy-Item $bundleOut (Join-Path $serverDir 'server.mjs') -Force
# 外置依赖跟着包走：app\server\node_modules\ws
$wsSrc = Join-Path $repo 'node_modules\ws'
if (-not (Test-Path $wsSrc)) { throw "找不到 ws：$wsSrc" }
$wsDst = Join-Path $serverDir 'node_modules\ws'
if (Test-Path $wsDst) { Remove-Item $wsDst -Recurse -Force }
Copy-Item $wsSrc $wsDst -Recurse -Force
Copy-Item (Join-Path $repo 'scripts\console\page') $serverDir -Recurse -Force
Copy-Item (Join-Path $repo 'scripts\console\processes.json') $serverDir -Force
$bundleManifest = Join-Path $repo 'scripts\console\processes.bundle.json'
if (Test-Path $bundleManifest) { Copy-Item $bundleManifest $serverDir -Force }

# 配置只剩端口：包态里后端在 app\server\server.mjs，不需要仓库路径。
# 开发态（没打 -OutDir 的 dist 目录）仍然可以手写 repo 指回仓库。
$config = [pscustomobject]@{ consolePort = 5740 } | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $appDir 'config.json'), $config, $enc)

# ── 3. Electron 运行时（首次才拷）──────────────────────
if ($SkipRuntime -and (Test-Path $exe)) {
  Step '运行时：已存在，跳过（-SkipRuntime）'
} else {
  Step '准备 Electron 运行时（356 MB，首次约 1 秒；已存在则覆盖）'
  $src = Join-Path $repo 'node_modules\electron\dist'
  if (-not (Test-Path (Join-Path $src 'electron.exe'))) {
    throw "找不到 Electron 运行时：$src（先跑 scripts\dev.cmd install）"
  }
  New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null
  Copy-Item -Path (Join-Path $src '*') -Destination $runtimeDir -Recurse -Force
  $rawExe = Join-Path $runtimeDir 'electron.exe'
  if (Test-Path $rawExe) { Move-Item $rawExe $exe -Force }
}

# ── 4. 启动器与快捷方式 ─────────────────────────────────
Step '写启动器'
$cmd = @'
@echo off
rem Launch the dev console shell (double-click friendly).
rem The shell must live OUTSIDE the workspace: the workspace ACL kills Chromium.
setlocal
set "EXE=%~dp0runtime\HUST-Exam-Console.exe"
set "APP=%~dp0app"
if not exist "%EXE%" goto :missing
start "" "%EXE%" "%APP%"
exit /b 0

:missing
echo.
echo   [X] Console runtime is missing.
echo       Run: powershell -ExecutionPolicy Bypass -File scripts\pack_console.ps1
echo.
pause
exit /b 1
'@
[IO.File]::WriteAllText((Join-Path $OutDir 'start-console.cmd'), $cmd.Replace("`r`n", "`n").Replace("`n", "`r`n"), $enc)

if (-not $NoShortcut) {
  $lnk = Join-Path $OutDir 'HUST 开发控制台.lnk'
  try {
    $ws = New-Object -ComObject WScript.Shell
    $shortcut = $ws.CreateShortcut($lnk)
    $shortcut.TargetPath = $exe
    $shortcut.Arguments = '"' + $appDir + '"'
    $shortcut.WorkingDirectory = $OutDir
    $shortcut.IconLocation = $exe + ',0'
    $shortcut.Description = 'HUST 考试系统 · 开发控制台'
    $shortcut.Save()
  } catch {
    Write-Host ('  生成快捷方式失败（不影响启动）：' + $_.Exception.Message) -ForegroundColor Yellow
  }
}

# ── 5. 汇报 ────────────────────────────────────────────
$size = (Get-ChildItem $OutDir -Recurse -File | Measure-Object -Property Length -Sum).Sum
Write-Host ''
Write-Host ('控制台目录  {0}  （{1:N1} MB）' -f $OutDir, ($size / 1MB))
Write-Host ('  运行时    {0}' -f $runtimeDir)
Write-Host ('  应用      {0}' -f $appDir)
Write-Host ('  双击      {0}' -f (Join-Path $OutDir 'start-console.cmd'))
if (-not $NoShortcut) { Write-Host ('  快捷方式  {0}' -f (Join-Path $OutDir 'HUST 开发控制台.lnk')) }
Write-Host ''
Write-Host '注意：壳的代码在 console-shell\src\，改完要**重跑本脚本**（几秒）；只改面板页面不用重打。'
Write-Host ''
Write-Host '★ 打出来的是**包态**控制台：它按本目录的上一级找 client\ 与 server\（读 processes.bundle.json）。' -ForegroundColor Yellow
Write-Host '  要在仓库里开发调试，用 scripts\console\start-web.cmd（6 张卡 + 测试数据），不要打成绿色目录。' -ForegroundColor Yellow
Write-Host ''
