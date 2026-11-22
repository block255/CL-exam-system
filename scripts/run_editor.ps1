# 试卷编辑器的开发运行脚本：区内构建 → 同步到区外 → 起区外 Electron
#
# 为什么不在工作区内直接跑：本工作区的 ACL 会让 Chromium 沙箱初始化失败
# （进程在加载应用代码前就以 0x80000003 退出）。所以「构建在区内、运行在区外」，
# 和客户端 / 管理端一个做法（设计 工程配置 §3.2）。
#
# 用法（PowerShell 5.1）：
#   powershell -ExecutionPolicy Bypass -File scripts\run_editor.ps1 -Dev    # 页面走 Vite 5751
#   powershell -ExecutionPolicy Bypass -File scripts\run_editor.ps1         # 页面走 editor-ui/dist
#
# -Dev 之前先起页面服务器：pnpm.cmd --filter @hust-exam/editor-ui dev

param(
  [switch]$Dev,
  [switch]$Wait,
  [string]$OutDir = 'D:\hust-exam-run\editor',
  [string]$ElectronDir = 'D:\hust-exam-run\_electron'
)

$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $repo 'editor-shell'))) {
  throw "不像仓库根：$repo"
}

# 1) 构建（区内）
Write-Host '[build] shared'
& pnpm.cmd --filter '@hust-exam/shared' build
if ($LASTEXITCODE -ne 0) { throw 'shared 构建失败' }

if (-not $Dev) {
  Write-Host '[build] editor-ui'
  & pnpm.cmd --filter '@hust-exam/editor-ui' build
  if ($LASTEXITCODE -ne 0) { throw 'editor-ui 构建失败' }
}

Write-Host '[build] editor-shell'
& pnpm.cmd --filter '@hust-exam/editor-shell' build
if ($LASTEXITCODE -ne 0) { throw 'editor-shell 构建失败' }

# 2) 区外的 Electron 运行时（第一次拷约 200 MB，之后复用）
$electronExe = Join-Path $ElectronDir 'electron.exe'
if (-not (Test-Path $electronExe)) {
  $src = Join-Path $repo 'node_modules\electron\dist'
  if (-not (Test-Path $src)) { throw "缺 Electron 运行时：$src（先跑 scripts\dev.cmd install）" }
  Write-Host "[copy] Electron 运行时 → $ElectronDir（一次性）"
  New-Item -ItemType Directory -Force -Path $ElectronDir | Out-Null
  Copy-Item -Path (Join-Path $src '*') -Destination $ElectronDir -Recurse -Force
}

# 3) 同步应用（只拷小文件）
Write-Host "[sync] $OutDir"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$distDst = Join-Path $OutDir 'dist'
Remove-Item -Recurse -Force $distDst -ErrorAction SilentlyContinue
Copy-Item -Recurse -Force (Join-Path $repo 'editor-shell\dist') $distDst
Copy-Item -Force (Join-Path $repo 'editor-shell\package.json') (Join-Path $OutDir 'package.json')
if (-not $Dev) {
  $uiDst = Join-Path $OutDir 'ui'
  Remove-Item -Recurse -Force $uiDst -ErrorAction SilentlyContinue
  Copy-Item -Recurse -Force (Join-Path $repo 'editor-ui\dist') $uiDst
}

# 4) 启动（区外）
if ($Dev) {
  $env:HUST_EXAM_EDITOR_DEV_URL = 'http://localhost:5751'
} else {
  Remove-Item Env:\HUST_EXAM_EDITOR_DEV_URL -ErrorAction SilentlyContinue
}
$log = Join-Path $OutDir 'run.log'
$err = Join-Path $OutDir 'run.err.log'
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