# 判题器的开发运行脚本：区内构建 → 同步到区外 → 起区外 Electron
#
# 为什么不在工作区内直接跑：本工作区的 ACL 会让 Chromium 沙箱初始化失败
# （进程在加载应用代码前就以 0x80000003 退出），而且 `runner-host.exe` 在区内
# 起不了 AppContainer。所以「构建在区内、运行在区外」，与客户端 / 编辑器同一做法。
#
# 用法（PowerShell 5.1）：
#   powershell -ExecutionPolicy Bypass -File scripts\run_grader.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\run_grader.ps1 -Dev    # 页面走 Vite 5752
#   powershell -ExecutionPolicy Bypass -File scripts\run_grader.ps1 -ToolsRoot D:\Hust-CL-Exam-System\run\client\resources\tools
#
# 工具链默认用区外副本（客户端 / 编辑器的包都带一份）。**不接受工作区里的 tools\**：
# 严格沙箱会对工具链跑 icacls，在开发机的 tools\ 上授权会破坏 ACL 继承（沙箱规格 §7）。
#
# -Dev 之前先起页面服务器：pnpm.cmd --filter @hust-exam/grader-ui dev

param(
  [switch]$Dev,
  [switch]$Wait,
  [string]$OutDir = 'D:\Hust-CL-Exam-System\run\grader',
  [string]$ElectronDir = 'D:\Hust-CL-Exam-System\run\_electron',
  [string]$ToolsRoot = ''
)

$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $repo 'grader-shell'))) {
  throw "不像仓库根：$repo"
}
$workspace = Split-Path (Split-Path $repo -Parent) -Parent

# 1) 工具链：判题器要 MinGW + Python；必须在工作区外
if ($ToolsRoot -eq '') {
  $candidates = @(
    'D:\Hust-CL-Exam-System\run\client\resources\tools',
    'D:\Hust-CL-Exam-System\run\editor-dist\resources\tools',
    'D:\Hust-CL-Exam-System\run\hust-exam-dev\client\resources\tools'
  )
  $ToolsRoot = $candidates | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'mingw\bin\gcc.exe') } | Select-Object -First 1
  if ($ToolsRoot -eq $null) {
    throw "找不到区外工具链：先跑 scripts\pack_client.ps1 或用 -ToolsRoot 指一个（要含 mingw\bin\gcc.exe 与 python\python.exe）"
  }
}
$ToolsRoot = [IO.Path]::GetFullPath($ToolsRoot)
if ($ToolsRoot.StartsWith($workspace, [StringComparison]::OrdinalIgnoreCase)) {
  throw "判题器的沙箱要求工具链在工作区外：$ToolsRoot`n请用 -ToolsRoot 指向包里的 resources\tools。"
}
if (-not (Test-Path -LiteralPath (Join-Path $ToolsRoot 'mingw\bin\gcc.exe'))) { throw "工具链里没有 gcc：$ToolsRoot" }
if (-not (Test-Path -LiteralPath (Join-Path $ToolsRoot 'python\python.exe'))) { throw "工具链里没有 python：$ToolsRoot" }

# 2) 构建（区内）
Write-Host '[build] shared / runner-core'
& pnpm.cmd run build:packages
if ($LASTEXITCODE -ne 0) { throw 'build:packages 失败' }

if (-not $Dev) {
  Write-Host '[build] grader-ui'
  & pnpm.cmd --filter '@hust-exam/grader-ui' build
  if ($LASTEXITCODE -ne 0) { throw 'grader-ui 构建失败' }
}

Write-Host '[build] grader-shell'
Push-Location (Join-Path $repo 'grader-shell')
try {
  & node build.mjs
  if ($LASTEXITCODE -ne 0) { throw 'grader-shell 构建失败' }
} finally {
  Pop-Location
}

Write-Host '[build] runner-host'
$rhCache = Join-Path $repo '_cache\runner-host'
& powershell -ExecutionPolicy Bypass -File (Join-Path $repo 'runner-host\build.ps1') -OutDir $rhCache
if (-not (Test-Path -LiteralPath (Join-Path $rhCache 'runner-host.exe'))) { throw 'runner-host 编译失败' }

# 3) 区外的 Electron 运行时（第一次拷约 200 MB，之后复用）
$electronExe = Join-Path $ElectronDir 'electron.exe'
if (-not (Test-Path -LiteralPath $electronExe)) {
  $src = Join-Path $repo 'node_modules\electron\dist'
  if (-not (Test-Path -LiteralPath $src)) { throw "缺 Electron 运行时：$src（先跑 scripts\dev.cmd install）" }
  Write-Host "[copy] Electron 运行时 → $ElectronDir（一次性）"
  New-Item -ItemType Directory -Force -Path $ElectronDir | Out-Null
  Copy-Item -Path (Join-Path $src '*') -Destination $ElectronDir -Recurse -Force
}

# 4) 同步应用（只拷小文件；runner-host 也放区外）
Write-Host "[sync] $OutDir"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$distDst = Join-Path $OutDir 'dist'
Remove-Item -Recurse -Force $distDst -ErrorAction SilentlyContinue
Copy-Item -Recurse -Force (Join-Path $repo 'grader-shell\dist') $distDst
Copy-Item -Force (Join-Path $repo 'grader-shell\package.json') (Join-Path $OutDir 'package.json')
if (-not $Dev) {
  $uiDst = Join-Path $OutDir 'ui'
  Remove-Item -Recurse -Force $uiDst -ErrorAction SilentlyContinue
  Copy-Item -Recurse -Force (Join-Path $repo 'grader-ui\dist') $uiDst
}
$resourcesDst = Join-Path $OutDir 'resources'
New-Item -ItemType Directory -Force -Path $resourcesDst | Out-Null
Copy-Item -LiteralPath (Join-Path $rhCache 'runner-host.exe') -Destination (Join-Path $resourcesDst 'runner-host.exe') -Force

# 5) 启动（区外）
$env:HUST_EXAM_TOOLS = $ToolsRoot
$env:HUST_EXAM_GRADER_RUNNER_CORE = Join-Path $repo 'packages\runner-core'
$env:HUST_EXAM_RUNNER_HOST = Join-Path $resourcesDst 'runner-host.exe'
$env:HUST_EXAM_GRADER_PROFILE = Join-Path $OutDir 'profile'
$env:HUST_EXAM_GRADER_BOOT_LOG = Join-Path $OutDir 'boot.log'
if ($Dev) {
  $env:HUST_EXAM_GRADER_DEV_URL = 'http://localhost:5752'
} else {
  Remove-Item Env:\HUST_EXAM_GRADER_DEV_URL -ErrorAction SilentlyContinue
}
Write-Host "[env] tools = $ToolsRoot"
Write-Host "[env] runner-host = $env:HUST_EXAM_RUNNER_HOST"
$log = Join-Path $OutDir 'out.log'
$err = Join-Path $OutDir 'err.log'
$startArgs = @{
  FilePath = $electronExe
  ArgumentList = @($OutDir)
  RedirectStandardOutput = $log
  RedirectStandardError = $err
}
if ($Wait) { $startArgs.Wait = $true }
Write-Host "[run] $electronExe `"$OutDir`"（Dev=$Dev）"
Start-Process @startArgs
Write-Host "[run] 日志：$log"
