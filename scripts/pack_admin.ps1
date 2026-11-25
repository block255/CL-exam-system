# ⚠️ 本文件必须以 UTF-8 BOM 保存
#
# 打「考试服务管理端」绿色目录（壳 + 页面 + 运行时）。下面这个位置是**开发机路径**，
# 换机器用 -OutDir 或 $env:HUST_EXAM_RUN 指定：
#
#   D:\Hust-CL-Exam-System\run\admin\
#   ├─ runtime\             Electron 运行时（electron.exe 已改名 HUST-Exam-Admin.exe）
#   ├─ app\                 main.cjs + preload.cjs + package.json + ui\ + server\server.mjs
#   ├─ data\                考试数据（壳第一次启动时建）
#   ├─ profile\             设定与日志（同上）
#   ├─ start-admin.cmd      双击入口
#   └─ HUST 考试管理端.lnk   快捷方式
#
# **为什么必须放工作区外**：工作区根有 `Everyone:(CI)(DENY)(DC)`，Chromium 在初始化阶段就以
# `0x80000003` 崩掉（客户端壳与控制台壳都实测过）。仓库里只留源码与本脚本。
#
#   powershell -ExecutionPolicy Bypass -File scripts\pack_admin.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\pack_admin.ps1 -SkipRuntime    # 只更新 app\ui
#   powershell -ExecutionPolicy Bypass -File scripts\pack_admin.ps1 -NoShortcut
#
# 包里**不写任何绝对路径**：数据根与设定目录由壳按"软件目录"自己算（见 admin-shell/src/main.ts 开头），
# 所以整个文件夹拷到别的机器、别的盘都照样用。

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
if ($OutDir -eq '') { $OutDir = Join-Path $runRoot 'admin' }

function Step([string]$text) { Write-Host "`n[pack] $text" -ForegroundColor Cyan }

$appDir = Join-Path $OutDir 'app'
$uiDir = Join-Path $appDir 'ui'
$runtimeDir = Join-Path $OutDir 'runtime'
$exe = Join-Path $runtimeDir 'HUST-Exam-Admin.exe'

if (Get-Process -Name 'HUST-Exam-Admin' -ErrorAction SilentlyContinue) {
  throw '管理端壳正在运行，先关掉它再打包。'
}

# ── 1. 构建壳与页面 ────────────────────────────────────
Step '构建壳（esbuild → admin-shell\dist\main.cjs + preload.cjs）'
& pnpm.cmd --filter '@hust-exam/admin-shell' run build
if ($LASTEXITCODE -ne 0) { throw 'admin-shell 构建失败' }

Step '构建页面（vite → admin-ui\dist，base=./ 供 file:// 加载）'
& pnpm.cmd --filter '@hust-exam/admin-ui' run build
if ($LASTEXITCODE -ne 0) { throw 'admin-ui 构建失败' }

$builtMain = Join-Path $repo 'admin-shell\dist\main.cjs'
$builtPreload = Join-Path $repo 'admin-shell\dist\preload.cjs'
$builtUi = Join-Path $repo 'admin-ui\dist\index.html'
foreach ($p in @($builtMain, $builtPreload, $builtUi)) {
  if (-not (Test-Path $p)) { throw "构建产物不存在：$p" }
}

# ── 1.5 考试服务打成一个文件 ─────────────────────────
# **绿色目录不能依赖仓库，也不能假设别的机器装了 Node**：把 server 用 esbuild 打成
# 单文件，壳用 Electron 自带的 Node 跑它（ELECTRON_RUN_AS_NODE=1），跟客户端壳拉引擎一个办法。
Step '打包考试服务（esbuild → app\server\server.mjs）'
$esbuild = Join-Path $repo 'node_modules\.bin\esbuild.cmd'
if (-not (Test-Path $esbuild)) { throw "找不到 esbuild：$esbuild（先跑 scripts\dev.cmd install）" }
# ★ 先打到**区内**再拷出去：沙箱只给工作区写权限，esbuild 直接写绿色目录（工作区外）会
#   `Failed to write to output file: Access is denied`（2026-11-15 实测；PowerShell 自己写区外是行的）
$bundleDir = Join-Path $repo '_cache\admin-server'
New-Item -ItemType Directory -Force -Path $bundleDir | Out-Null
$bundleOut = Join-Path $bundleDir 'server.mjs'
& $esbuild (Join-Path $repo 'server\src\index.ts') --bundle --platform=node --format=esm --target=node22 --outfile=$bundleOut
if ($LASTEXITCODE -ne 0) { throw '考试服务打包失败' }
if (-not (Test-Path $bundleOut)) { throw "打包产物不存在：$bundleOut" }

$serverDir = Join-Path $appDir 'server'
if (Test-Path $serverDir) { Remove-Item $serverDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $serverDir | Out-Null
$serverOut = Join-Path $serverDir 'server.mjs'
Copy-Item $bundleOut $serverOut -Force
if (-not (Test-Path $serverOut)) { throw "拷贝失败：$serverOut" }

# ── 2. 应用文件 ────────────────────────────────────────
Step '拷应用产物'
New-Item -ItemType Directory -Force -Path $uiDir | Out-Null
Copy-Item $builtMain (Join-Path $appDir 'main.cjs') -Force
Copy-Item $builtPreload (Join-Path $appDir 'preload.cjs') -Force
# 页面换版会换文件名（带 hash），旧 assets 不清掉会一直堆着
if (Test-Path $uiDir) { Remove-Item $uiDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $uiDir | Out-Null
Copy-Item -Path (Join-Path $repo 'admin-ui\dist\*') -Destination $uiDir -Recurse -Force

$enc = New-Object System.Text.UTF8Encoding($false)
# 版本必须跟 `admin-shell\package.json` 走：程序自报的版本（`app.getVersion()`）读的就是这份
# package.json。写死 0.1.0 时，服务端装成 0.2.x 也会自报 0.1.0 → 「检查更新」永远提示有新版。
$shellVersion = (Get-Content -LiteralPath (Join-Path $repo 'admin-shell\package.json') -Encoding UTF8 | ConvertFrom-Json).version
if ([string]::IsNullOrWhiteSpace($shellVersion)) { throw 'admin-shell\package.json 里没有 version' }
$appPkg = [pscustomobject]@{ name = 'hust-exam-admin'; version = $shellVersion; main = 'main.cjs' } | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $appDir 'package.json'), $appPkg, $enc)

# 旧版本把打包机的绝对路径（repo / dataRootBase）写进 config.json。
# 现在壳按"软件目录"自己算数据根与设定目录，这个文件不该存在——留着会被误当成配置。
$staleConfig = Join-Path $appDir 'config.json'
if (Test-Path $staleConfig) { Remove-Item $staleConfig -Force }

# ── 3. Electron 运行时（首次才拷）──────────────────────
if ($SkipRuntime -and (Test-Path $exe)) {
  Step '运行时：已存在，跳过（-SkipRuntime）'
} else {
  Step '准备 Electron 运行时（356 MB；已存在则覆盖）'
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
rem Launch the exam admin shell (double-click friendly).
rem The shell must live OUTSIDE the workspace: the workspace ACL kills Chromium.
setlocal
set "EXE=%~dp0runtime\HUST-Exam-Admin.exe"
set "APP=%~dp0app"
if not exist "%EXE%" goto :missing
start "" "%EXE%" "%APP%"
exit /b 0

:missing
echo.
echo   [X] Admin runtime is missing.
echo       Run: powershell -ExecutionPolicy Bypass -File scripts\pack_admin.ps1
echo.
pause
exit /b 1
'@
[IO.File]::WriteAllText((Join-Path $OutDir 'start-admin.cmd'), $cmd.Replace("`r`n", "`n").Replace("`n", "`r`n"), $enc)

if (-not $NoShortcut) {
  $lnk = Join-Path $OutDir 'HUST 考试管理端.lnk'
  try {
    $ws = New-Object -ComObject WScript.Shell
    $shortcut = $ws.CreateShortcut($lnk)
    $shortcut.TargetPath = $exe
    $shortcut.Arguments = '"' + $appDir + '"'
    $shortcut.WorkingDirectory = $OutDir
    $shortcut.IconLocation = $exe + ',0'
    $shortcut.Description = 'HUST 考试系统 · 管理端'
    $shortcut.Save()
  } catch {
    Write-Host ('  生成快捷方式失败（不影响启动）：' + $_.Exception.Message) -ForegroundColor Yellow
  }
}

# ── 4.5 exe 图标与版本资源 ─────────────────────────────
Step '写 exe 图标与版本资源（rcedit）'
& (Join-Path $PSScriptRoot 'set_exe_meta.ps1') -Exe $exe -Product admin

# ── 5. 汇报 ────────────────────────────────────────────
$size = (Get-ChildItem $OutDir -Recurse -File | Measure-Object -Property Length -Sum).Sum
Write-Host ''
Write-Host ('管理端目录  {0}  （{1:N1} MB）' -f $OutDir, ($size / 1MB))
Write-Host ('  运行时    {0}' -f $runtimeDir)
Write-Host ('  应用      {0}' -f $appDir)
Write-Host ('  数据/设定 {0}\data、{0}\profile（壳第一次启动时建）' -f $OutDir)
Write-Host ('  双击      {0}' -f (Join-Path $OutDir 'start-admin.cmd'))
if (-not $NoShortcut) { Write-Host ('  快捷方式  {0}' -f (Join-Path $OutDir 'HUST 考试管理端.lnk')) }
Write-Host ''
Write-Host '注意：壳改完要**重跑本脚本**；页面改完也要重跑（页面是打进壳里的）。'
Write-Host ''
