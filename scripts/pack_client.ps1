# ⚠️ 本文件必须以 UTF-8 BOM 保存
#
# 打「客户端绿色目录」：dist-client\ 里放好 Electron 运行体、前端产物、引擎、工具链，
# 双击 HUST-Exam-Client.exe 就能用（不需要装 Node、不需要装编译器）。
#
#   powershell -ExecutionPolicy Bypass -File scripts\pack_client.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\pack_client.ps1 -CopyTools     # 工具链真拷贝（给别的机器）
#   powershell -ExecutionPolicy Bypass -File scripts\pack_client.ps1 -SkipBuild     # 复用已有产物，只重装目录
#
# 为什么默认**目录联接**而不是拷贝工具链：tools\mingw 有 398 MB / 4344 个文件，
# 每次构建都拷一遍太慢。要拿出去分发时加 -CopyTools。
#
# 目录形状（Electron 的约定：exe 旁边的 resources\app 就是应用根）：
#   dist-client\
#   ├─ HUST-Exam-Client.exe        ← 由 electron.exe 改名而来
#   ├─ *.dll / locales / resources\default_app.asar ...
#   ├─ resources\
#   │  ├─ app\
#   │  │  ├─ package.json          {"main":"main.cjs"}
#   │  │  ├─ main.cjs / preload.cjs
#   │  │  ├─ web\                  ← app/dist 的全部产物
#   │  │  ├─ engine\               ← 引擎 TS 源码 + 自己的 package.json（type=module）
#   │  │  └─ node_modules\         ← 只带 ws 与两个内部包
#   │  └─ tools\mingw\             ← 语言包里的 {tools}
#   └─ ...

param(
  [string]$OutDir = '',
  [switch]$CopyTools,
  [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')

$repo = Split-Path -Parent $PSScriptRoot
if ($OutDir -eq '') { $OutDir = Join-Path $repo 'dist-client' }

function Step([string]$text) { Write-Host "`n[pack] $text" -ForegroundColor Cyan }
function Copy-Dir([string]$from, [string]$to) {
  if (-not (Test-Path -LiteralPath $from)) { throw "缺少目录：$from" }
  New-Item -ItemType Directory -Force -Path $to | Out-Null
  # 注意用 -Path（会展开通配符）；-LiteralPath 不展开，会把 '*' 当字面文件名
  Copy-Item -Path (Join-Path $from '*') -Destination $to -Recurse -Force
}

# ── 1. 构建 ────────────────────────────────────────────
if (-not $SkipBuild) {
  Step '构建共享包（引擎依赖它们的 dist）'
  & pnpm.cmd run build:packages
  if ($LASTEXITCODE -ne 0) { throw 'build:packages 失败' }

  Step '构建前端（Vite）'
  & pnpm.cmd --filter '@hust-exam/app' run build
  if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }

  Step '构建壳（esbuild → desktop\dist）'
  & pnpm.cmd --filter '@hust-exam/desktop' run build
  if ($LASTEXITCODE -ne 0) { throw '壳构建失败' }
}

foreach ($need in @('app\dist\index.html', 'desktop\dist\main.cjs', 'desktop\dist\preload.cjs')) {
  if (-not (Test-Path -LiteralPath (Join-Path $repo $need))) { throw "缺少产物：$need（先去掉 -SkipBuild）" }
}

# ── 2. 清空输出 ────────────────────────────────────────
Step "准备输出目录 $OutDir"
if (Test-Path -LiteralPath $OutDir) { Remove-Item -LiteralPath $OutDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

# ── 3. Electron 运行体 ─────────────────────────────────
Step '铺 Electron 运行体'
$electronDist = Join-Path $repo 'node_modules\electron\dist'
if (-not (Test-Path -LiteralPath (Join-Path $electronDist 'electron.exe'))) {
  throw "没找到 Electron 运行体：$electronDist`n先跑 scripts\fix_electron.ps1"
}
Copy-Dir $electronDist $OutDir
# Electron 本体改名成 -App：对外的 HUST-Exam-Client.exe 是下面编译的启动器
# （启动器负责"沙箱起不来就降级重试一次"，见 desktop\launcher\launcher.c）
Move-Item -LiteralPath (Join-Path $OutDir 'electron.exe') -Destination (Join-Path $OutDir 'HUST-Exam-Client-App.exe')

Step '编译启动器（用随包 gcc）'
$gcc = Join-Path $repo 'tools\mingw\bin\gcc.exe'
if (-not (Test-Path -LiteralPath $gcc)) { throw "缺少编译器：$gcc`n先跑 scripts\fetch_tools.ps1" }
$env:TMP = (Join-Path $repo '_cache\tmp'); $env:TEMP = $env:TMP
New-Item -ItemType Directory -Force -Path $env:TMP | Out-Null
# 必须**先在工作区内**编译再拷出去：gcc 的孙子进程（ld.exe）写不了工作区外，
# 沙箱下会报 `cannot open output file ... Permission denied`（工程配置 §6 记过这条）
$launcherBuild = Join-Path $repo '_cache\launcher-build'
New-Item -ItemType Directory -Force -Path $launcherBuild | Out-Null
$launcherExe = Join-Path $launcherBuild 'HUST-Exam-Client.exe'
& $gcc -O2 -municode -mwindows -o $launcherExe (Join-Path $repo 'desktop\launcher\launcher.c')
if ($LASTEXITCODE -ne 0) { throw "启动器编译失败（gcc 退出码 $LASTEXITCODE）" }
Copy-Item -LiteralPath $launcherExe -Destination (Join-Path $OutDir 'HUST-Exam-Client.exe') -Force

# ── 4. 应用目录 ────────────────────────────────────────
$app = Join-Path $OutDir 'resources\app'
New-Item -ItemType Directory -Force -Path $app | Out-Null

Step '壳的入口与预加载'
Copy-Item -LiteralPath (Join-Path $repo 'desktop\dist\main.cjs') -Destination $app
Copy-Item -LiteralPath (Join-Path $repo 'desktop\dist\preload.cjs') -Destination $app
@'
{
  "name": "hust-exam-client",
  "version": "0.1.0",
  "private": true,
  "main": "main.cjs"
}
'@ | Set-Content -LiteralPath (Join-Path $app 'package.json') -Encoding ascii

Step '前端产物 → resources\app\web'
Copy-Dir (Join-Path $repo 'app\dist') (Join-Path $app 'web')

Step '引擎源码 → resources\app\engine'
Copy-Dir (Join-Path $repo 'engine\src') (Join-Path $app 'engine\src')
# 引擎是 .ts，要靠这个 package.json 才会被当成 ESM 加载
'{ "type": "module" }' | Set-Content -LiteralPath (Join-Path $app 'engine\package.json') -Encoding ascii

Step '引擎运行时依赖（ws + 两个内部包）'
$nm = Join-Path $app 'node_modules'
New-Item -ItemType Directory -Force -Path (Join-Path $nm '@hust-exam') | Out-Null
Copy-Dir (Join-Path $repo 'node_modules\ws') (Join-Path $nm 'ws')
foreach ($pkg in @('shared', 'runner-core')) {
  $src = Join-Path $repo "packages\$pkg"
  $dst = Join-Path $nm "@hust-exam\$pkg"
  New-Item -ItemType Directory -Force -Path $dst | Out-Null
  Copy-Item -LiteralPath (Join-Path $src 'package.json') -Destination $dst
  Copy-Dir (Join-Path $src 'dist') (Join-Path $dst 'dist')
  # 语言包与 prelude 是**运行期读的磁盘文件**，必须跟着走（runner-core 按包根解析）
  foreach ($extra in @('languages', 'runtime')) {
    if (Test-Path -LiteralPath (Join-Path $src $extra)) { Copy-Dir (Join-Path $src $extra) (Join-Path $dst $extra) }
  }
}

# ── 5. 工具链 ──────────────────────────────────────────
# C/C++ 必带；Python 有了就一起带（没有不报错，只是这门语言在包里不可用）。
$toolsOut = Join-Path $OutDir 'resources\tools'
New-Item -ItemType Directory -Force -Path $toolsOut | Out-Null
$mingwSrc = Join-Path $repo 'tools\mingw'
if (-not (Test-Path -LiteralPath (Join-Path $mingwSrc 'bin\gcc.exe'))) {
  throw "缺少工具链：$mingwSrc`n先跑 scripts\fetch_tools.ps1"
}
$toolDirs = @('mingw')
$pythonSrc = Join-Path $repo 'tools\python'
if (Test-Path -LiteralPath (Join-Path $pythonSrc 'python.exe')) {
  $toolDirs += 'python'
} else {
  Write-Host '[pack] 没有 tools\python：包里不带 Python（跑一次 fetch_tools.ps1 可生成）'
}
if ($CopyTools) {
  Step "拷贝工具链（$($toolDirs -join ' + ')，398 MB+，会慢）"
  foreach ($dir in $toolDirs) { Copy-Dir (Join-Path $repo "tools\$dir") (Join-Path $toolsOut $dir) }
} else {
  Step "联接工具链（$($toolDirs -join ' + ')；不拷贝，分发时加 -CopyTools）"
  foreach ($dir in $toolDirs) {
    $dst = Join-Path $toolsOut $dir
    if (Test-Path -LiteralPath $dst) { (Get-Item -LiteralPath $dst).Delete() }
    New-Item -ItemType Junction -Path $dst -Target (Join-Path $repo "tools\$dir") | Out-Null
  }
}

# ── 5.1 容器宿主 + 沙箱授权 ────────────────────────────
# runner-host.exe 把学生程序关进 AppContainer + Job Object（规格 notes\design\共享\沙箱.md）。
# 它是 C# 编的 .NET Framework 程序，Windows 10/11 自带运行时。
Step '编译容器宿主（runner-host）'
$rhCache = Join-Path $repo '_cache\runner-host'
& powershell -ExecutionPolicy Bypass -File (Join-Path $repo 'runner-host\build.ps1') -OutDir $rhCache
$rhExe = Join-Path $rhCache 'runner-host.exe'
if (-not (Test-Path -LiteralPath $rhExe)) { throw 'runner-host 编译失败（没有产物）' }
Copy-Item -LiteralPath $rhExe -Destination (Join-Path $OutDir 'resources\runner-host.exe') -Force

# 授权 = 往工具链目录的 ACL 上加一条"允许容器身份只读"。
# 只对真拷贝做：联接指向开发机的工作区，授权会写到工作区里去。
# 失败不致命 —— 引擎启动时会自己再补一次（规格 §6），这里只是省掉那几秒。
if ($CopyTools) {
  Step '给工具链授权（容器身份只读）'
  try {
    $sid = (& (Join-Path $OutDir 'resources\runner-host.exe') --print-sid 2>$null) -join ''
    $sid = $sid.Trim()
    if ($sid -notmatch '^S-1-15-2-') { throw "算不出容器身份 SID（拿到「$sid」）" }
    & icacls.exe (Join-Path $toolsOut 'mingw') /grant "*${sid}:(OI)(CI)RX" /T /C | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "icacls 退出码 $LASTEXITCODE" }
    Write-Host "[pack] 工具链已授权给 $sid"
  } catch {
    Write-Host "[pack] 授权跳过：$($_.Exception.Message)" -ForegroundColor Yellow
    Write-Host '        引擎首次启动时会自己补（规格 §6），不影响使用' -ForegroundColor Yellow
  }
} else {
  Write-Host '[pack] 工具链是联接，跳过授权（分发时用 -CopyTools）' -ForegroundColor Yellow
}

# ── 6. 诊断启动器 ──────────────────────────────────────
# 纯 ASCII 内容（避免 .cmd 的编码坑）；双击它会等客户端退出并打印退出码，
# 同时把 Chromium 自己的日志写到 chrome-debug.log —— 定位"双击没反应"就靠它。
# 注意这里跑的是 **-App**（Electron 本体），故意绕过外面的启动器：
# 要看到的就是"带沙箱时到底退多少"，而不是启动器重试之后的结果。
Step '生成 diagnose.cmd'
$diagnose = @'
@echo off
cd /d "%~dp0"
echo Running Electron directly (no launcher, no fallback)...
start /wait "" "%~dp0HUST-Exam-Client-App.exe" --enable-logging=file --log-file="%~dp0chrome-debug.log" %*
echo.
echo Exit code: %ERRORLEVEL%   ^(0 = ok, -2147483645 = chromium sandbox could not start^)
echo Logs: %LOCALAPPDATA%\hust-exam-client\logs
pause
'@
Set-Content -LiteralPath (Join-Path $OutDir 'diagnose.cmd') -Value $diagnose -Encoding ascii

# ── 7. 自检 ────────────────────────────────────────────
Step '自检'
$checks = @(
  'HUST-Exam-Client.exe',
  'HUST-Exam-Client-App.exe',
  'resources\app\main.cjs',
  'resources\app\preload.cjs',
  'resources\app\package.json',
  'resources\app\web\index.html',
  'resources\app\engine\src\index.ts',
  'resources\app\engine\package.json',
  'resources\app\node_modules\ws\package.json',
  'resources\app\node_modules\@hust-exam\shared\dist\index.js',
  'resources\app\node_modules\@hust-exam\runner-core\dist\index.js',
  'resources\app\node_modules\@hust-exam\runner-core\languages\c.json',
  'resources\app\node_modules\@hust-exam\runner-core\runtime\stdio-unbuffered.h',
  'resources\tools\mingw\bin\gcc.exe'
)
$missing = @()
foreach ($rel in $checks) {
  if (-not (Test-Path -LiteralPath (Join-Path $OutDir $rel))) { $missing += $rel }
}
if ($missing.Count -gt 0) { throw ("自检失败，缺少：" + ($missing -join '、')) }

$sizeMb = [math]::Round(((Get-ChildItem -LiteralPath $OutDir -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum) / 1MB, 1)
Write-Host ""
Write-Host "[pack] 完成：$OutDir" -ForegroundColor Green
Write-Host "[pack] 体积约 $sizeMb MB（工具链联接时不含其 398 MB）"
Write-Host "[pack] 双击：$(Join-Path $OutDir 'HUST-Exam-Client.exe')"

exit 0
