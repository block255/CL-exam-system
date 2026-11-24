# 打「判题器绿色目录」：Electron 运行体 + 壳 + 页面 + runner-core + MinGW/Python + runner-host。
#
# 用法（PowerShell 5.1）：
#   powershell -ExecutionPolicy Bypass -File scripts\pack_grader.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\pack_grader.ps1 -OutDir D:\Hust-CL-Exam-System\run\grader-dist
#   powershell -ExecutionPolicy Bypass -File scripts\pack_grader.ps1 -SkipBuild     # 复用已有产物
#   powershell -ExecutionPolicy Bypass -File scripts\pack_grader.ps1 -SkipTools     # 迭代时不重拷工具链
#
# 目录形状（沿用客户端 / 客户端编辑器的约定：exe 旁边的 resources\app 就是应用根）：
#   grader-dist\
#   ├─ HUST-Exam-Grader.exe
#   ├─ resources\
#   │  ├─ app\                  main.cjs / preload.cjs / grade-worker.mjs / rerun-worker.mjs / ui\
#   │  ├─ runner-core\          languages\ + runtime\
#   │  ├─ tools\                mingw\ + python\（真拷贝）
#   │  └─ runner-host.exe       AppContainer + Job Object 宿主
#   ├─ start-grader.cmd
#   └─ data\                   判题记录（跟包走）
#
# 本文件是 .ps1，必须以 UTF-8 BOM 保存（PowerShell 5.1 靠 BOM 才按 UTF-8 读中文）。

param(
  [string]$OutDir = '',
  [switch]$SkipBuild,
  [switch]$SkipTools
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')

$repo = Split-Path -Parent $PSScriptRoot
$workspace = Split-Path (Split-Path $repo -Parent) -Parent
# 开发机默认值（绿色目录在工作区外）；换机器用 $env:HUST_EXAM_RUN 或 -OutDir 指定
$runRoot = if ($env:HUST_EXAM_RUN) { $env:HUST_EXAM_RUN } else { 'D:\Hust-CL-Exam-System\run' }
if ($OutDir -eq '') { $OutDir = Join-Path $runRoot 'grader-dist' }
$OutDir = [IO.Path]::GetFullPath($OutDir)

$exeName = 'HUST-Exam-Grader.exe'

function Step([string]$text) { Write-Host "`n[grader] $text" -ForegroundColor Cyan }
function Note([string]$text) { Write-Host "         $text" -ForegroundColor DarkGray }
function Copy-Dir([string]$from, [string]$to) {
  if (-not (Test-Path -LiteralPath $from)) { throw "缺少目录：$from" }
  New-Item -ItemType Directory -Force -Path $to | Out-Null
  # 用 -Path（会展开通配符）；-LiteralPath 不展开，会把 '*' 当字面文件名
  Copy-Item -Path (Join-Path $from '*') -Destination $to -Recurse -Force
}

# ── 0. 落点检查 ─────────────────────────────────────────
if ($OutDir.TrimEnd('\') -eq $repo.TrimEnd('\')) { throw '绿色目录不能就是仓库根。' }
$outside = -not $OutDir.StartsWith($workspace, [StringComparison]::OrdinalIgnoreCase)
if (-not $outside) {
  Note '⚠ 产物在工作区内：能打包，但 runner-host 与 Chromium 沙箱可能起不来。'
  Note '  验证请把目录拷到工作区外（或直接用到工作区外的 -OutDir）。'
}
if (Get-Process -Name 'HUST-Exam-Grader' -ErrorAction SilentlyContinue) {
  throw '判题器还在运行：先关掉窗口再打包（否则 exe / resources 会被占用）。'
}

# ── 1. 构建 ────────────────────────────────────────────
if (-not $SkipBuild) {
  Step '构建共享包（worker 依赖它们的 dist）'
  & pnpm.cmd run build:packages
  if ($LASTEXITCODE -ne 0) { throw 'build:packages 失败' }

  Step '构建页面（Vite → grader-ui\dist）'
  & pnpm.cmd --filter '@hust-exam/grader-ui' run build
  if ($LASTEXITCODE -ne 0) { throw 'grader-ui 构建失败' }

  Step '构建壳与 worker（esbuild → grader-shell\dist）'
  Push-Location (Join-Path $repo 'grader-shell')
  try {
    & node build.mjs
    if ($LASTEXITCODE -ne 0) { throw 'grader-shell 构建失败' }
  } finally {
    Pop-Location
  }
}

foreach ($need in @(
    'grader-ui\dist\index.html',
    'grader-shell\dist\main.cjs',
    'grader-shell\dist\preload.cjs',
    'grader-shell\dist\grade-worker.mjs',
    'grader-shell\dist\rerun-worker.mjs'
  )) {
  if (-not (Test-Path -LiteralPath (Join-Path $repo $need))) { throw "缺少产物：$need（先去掉 -SkipBuild）" }
}

# runner-host 每次重新编译：C# 源码变化不会被 -SkipBuild 跳过
Step '编译容器宿主（runner-host）'
$rhCache = Join-Path $repo '_cache\runner-host'
& powershell -ExecutionPolicy Bypass -File (Join-Path $repo 'runner-host\build.ps1') -OutDir $rhCache
if (-not (Test-Path -LiteralPath (Join-Path $rhCache 'runner-host.exe'))) { throw 'runner-host 编译失败（没有产物）' }

# ── 2. 准备输出（保留 data\）─────────────────────────────
Step "准备输出目录 $OutDir"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
Get-ChildItem -LiteralPath $OutDir -Force | Where-Object { $_.Name -notin @('data', 'resources') } | ForEach-Object {
  Remove-Item -LiteralPath $_.FullName -Recurse -Force
}
# resources 里只清程序文件；-SkipTools 时把已经拷好的工具链留下
$resourcesDir = Join-Path $OutDir 'resources'
if (Test-Path -LiteralPath $resourcesDir) {
  Get-ChildItem -LiteralPath $resourcesDir -Force | Where-Object {
    -not ($SkipTools -and $_.Name -eq 'tools')
  } | ForEach-Object {
    Remove-Item -LiteralPath $_.FullName -Recurse -Force
  }
}

# ── 3. Electron 运行体 ─────────────────────────────────
Step '铺 Electron 运行体'
$electronDist = Join-Path $repo 'node_modules\electron\dist'
if (-not (Test-Path -LiteralPath (Join-Path $electronDist 'electron.exe'))) {
  throw "没找到 Electron 运行体：$electronDist`n先跑 scripts\fix_electron.ps1"
}
Copy-Dir $electronDist $OutDir
Move-Item -LiteralPath (Join-Path $OutDir 'electron.exe') -Destination (Join-Path $OutDir $exeName) -Force

# ── 4. 应用（resources\app）────────────────────────────
Step '壳与页面 → resources\app'
$appDir = Join-Path $OutDir 'resources\app'
New-Item -ItemType Directory -Force -Path $appDir | Out-Null
Copy-Dir (Join-Path $repo 'grader-shell\dist') $appDir
Copy-Dir (Join-Path $repo 'grader-ui\dist') (Join-Path $appDir 'ui')

$shellVersion = (Get-Content -LiteralPath (Join-Path $repo 'grader-shell\package.json') -Encoding UTF8 | ConvertFrom-Json).version
if ([string]::IsNullOrWhiteSpace($shellVersion)) { $shellVersion = '0.1.0' }
$pkg = [ordered]@{ name = 'hust-exam-grader'; version = $shellVersion; private = $true; main = 'main.cjs' }
$enc = New-Object System.Text.UTF8Encoding($false)
[IO.File]::WriteAllText(
  (Join-Path $appDir 'package.json'),
  (($pkg | ConvertTo-Json -Compress) + "`n"),
  $enc
)

# ── 5. runner-core 的语言包与 prelude（运行期按磁盘读）──
Step 'runner-core 语言包与 prelude → resources\runner-core'
$runnerCoreOut = Join-Path $OutDir 'resources\runner-core'
foreach ($extra in @('languages', 'runtime')) {
  Copy-Dir (Join-Path $repo "packages\runner-core\$extra") (Join-Path $runnerCoreOut $extra)
}

# ── 6. 工具链（MinGW + Python，必须真拷贝）──────────────
$toolsOut = Join-Path $OutDir 'resources\tools'
if (-not $SkipTools) {
  Step '工具链 → resources\tools（真拷贝，不是 junction）'
  New-Item -ItemType Directory -Force -Path $toolsOut | Out-Null
  $mingw = Join-Path $repo 'tools\mingw'
  if (-not (Test-Path -LiteralPath (Join-Path $mingw 'bin\gcc.exe'))) {
    throw "缺少工具链：$mingw`n先跑 scripts\fetch_tools.ps1"
  }
  Copy-Dir $mingw (Join-Path $toolsOut 'mingw')
  $python = Join-Path $repo 'tools\python'
  if (-not (Test-Path -LiteralPath (Join-Path $python 'python.exe'))) {
    throw "缺少 Python 运行时：$python`n判题器要判 Python，先跑 scripts\fetch_tools.ps1"
  }
  Copy-Dir $python (Join-Path $toolsOut 'python')
} else {
  foreach ($need in @('mingw\bin\gcc.exe', 'python\python.exe')) {
    if (-not (Test-Path -LiteralPath (Join-Path $toolsOut $need))) {
      throw "用了 -SkipTools，但 $toolsOut\$need 不存在（先去一次掉这个开关）"
    }
  }
}

# ── 7. runner-host + 预授工具链只读 ────────────────────
Step 'runner-host → resources\runner-host.exe'
$rhExe = Join-Path $OutDir 'resources\runner-host.exe'
Copy-Item -LiteralPath (Join-Path $rhCache 'runner-host.exe') -Destination $rhExe -Force

if ($outside) {
  Step '预授工具链只读 ACE（真拷贝上才做）'
  $sid = (& $rhExe --print-sid --create 2>$null) -join ''
  $sid = $sid.Trim()
  if ($sid -notmatch '^S-1-15-2-') { throw "算不出容器身份 SID（拿到「$sid」）" }
  & icacls.exe $toolsOut /grant "*${sid}:(OI)(CI)RX" /T /C | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "给工具链授权失败（icacls 退出码 $LASTEXITCODE）" }
} else {
  Note '产物在工作区内，跳过预授权；运行时 initSandbox 会再补（但要先把目录搬到区外）。'
}

# ── 8. 入口 ────────────────────────────────────────────
Step '写 start-grader.cmd（无 BOM ＋ 全 ASCII ＋ CRLF）'
$launcher = @'
@echo off
rem HUST exam system - grader (double-click friendly).
setlocal
if not exist "%~dp0HUST-Exam-Grader.exe" goto :missing
start "" "%~dp0HUST-Exam-Grader.exe"
exit /b 0

:missing
echo.
echo   [X] HUST-Exam-Grader.exe is missing.
echo       Re-run scripts\pack_grader.ps1 to build the green folder.
echo.
pause
exit /b 1
'@
[IO.File]::WriteAllText(
  (Join-Path $OutDir 'start-grader.cmd'),
  $launcher.Replace("`r`n", "`n").Replace("`n", "`r`n"),
  $enc
)

# ── 9. 自检 ────────────────────────────────────────────
Step '自检'
$fail = New-Object System.Collections.Generic.List[string]

$must = @(
  @{ Path = (Join-Path $OutDir $exeName); What = '入口 exe' },
  @{ Path = (Join-Path $appDir 'package.json'); What = 'app\package.json' },
  @{ Path = (Join-Path $appDir 'main.cjs'); What = '壳 main.cjs' },
  @{ Path = (Join-Path $appDir 'preload.cjs'); What = '壳 preload.cjs' },
  @{ Path = (Join-Path $appDir 'grade-worker.mjs'); What = '判题 worker' },
  @{ Path = (Join-Path $appDir 'rerun-worker.mjs'); What = '重跑 worker' },
  @{ Path = (Join-Path $appDir 'ui\index.html'); What = '页面 index.html' },
  @{ Path = (Join-Path $runnerCoreOut 'languages\c.json'); What = 'C 语言包' },
  @{ Path = (Join-Path $runnerCoreOut 'languages\cpp.json'); What = 'C++ 语言包' },
  @{ Path = (Join-Path $runnerCoreOut 'languages\python.json'); What = 'Python 语言包' },
  @{ Path = (Join-Path $runnerCoreOut 'runtime\stdio-unbuffered.h'); What = 'prelude' },
  @{ Path = (Join-Path $toolsOut 'mingw\bin\gcc.exe'); What = 'MinGW gcc' },
  @{ Path = (Join-Path $toolsOut 'python\python.exe'); What = 'Python 运行时' },
  @{ Path = $rhExe; What = 'runner-host.exe' },
  @{ Path = (Join-Path $OutDir 'start-grader.cmd'); What = '入口 cmd' }
)
foreach ($item in $must) {
  if (-not (Test-Path -LiteralPath $item.Path)) { $fail.Add("缺少$($item.What)：$($item.Path)") }
}

foreach ($name in @('mingw', 'python')) {
  $dir = Join-Path $toolsOut $name
  if (Test-Path -LiteralPath $dir) {
    $attrs = (Get-Item -LiteralPath $dir).Attributes
    if ($attrs -band [IO.FileAttributes]::ReparsePoint) {
      $fail.Add("resources\tools\$name 是目录联接（junction），搬走就断链：要真拷贝")
    }
  }
}

# 零本机路径：文本产物里不许出现盘符或仓库路径
foreach ($file in @((Join-Path $OutDir 'start-grader.cmd'), (Join-Path $appDir 'package.json'))) {
  if (-not (Test-Path -LiteralPath $file)) { $fail.Add("自检要看这个文件，但它不在：$file"); continue }
  $text = [IO.File]::ReadAllText($file)
  if ($text -match '[A-Za-z]:\\') { $fail.Add("文本产物里有盘符：$file") }
  if ($text.IndexOf($repo, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $fail.Add("文本产物里有仓库路径：$file") }
}

# 快捷方式一律不带（.lnk 里是绝对路径）
$lnks = @(Get-ChildItem -LiteralPath $OutDir -Recurse -Filter *.lnk -ErrorAction SilentlyContinue)
if ($lnks.Count -gt 0) { $fail.Add("绿色目录里不许有快捷方式：$($lnks[0].FullName)") }

if ($fail.Count -gt 0) {
  Write-Host "`n[grader] 自检失败：" -ForegroundColor Red
  foreach ($item in $fail) { Write-Host "  - $item" -ForegroundColor Red }
  throw "判题器打包自检失败（$($fail.Count) 项）"
}

# ── 9.5 exe 图标与版本资源 ─────────────────────────────
Step '写 exe 图标与版本资源（rcedit）'
& (Join-Path $PSScriptRoot 'set_exe_meta.ps1') -Exe (Join-Path $OutDir $exeName) -Product grader

# ── 10. 汇总 ───────────────────────────────────────────
$sizeMb = [math]::Round(((Get-ChildItem -LiteralPath $OutDir -Recurse -File | Measure-Object Length -Sum).Sum) / 1MB, 1)
Step '完成'
Note "目录：$OutDir（$sizeMb MB）"
Note "入口：$OutDir\$exeName（或 start-grader.cmd）"
Note "数据：$OutDir\data\（跟包走；不可写时回落 %LOCALAPPDATA%\hust-exam-grader\data）"
Note '壳按自己的位置解析 resources\ 下的页面、语言包、工具链与 runner-host。'
