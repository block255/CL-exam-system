# 试卷编辑器的开发运行脚本：区内构建 → 同步到区外 → 起区外 Electron
#
# 为什么不在工作区内直接跑：本工作区的 ACL 会让 Chromium 沙箱初始化失败
# （进程在加载应用代码前就以 0x80000003 退出）。所以「构建在区内、运行在区外」，
# 和客户端 / 管理端一个做法（设计 工程配置 §3.2）。
#
# 用法（PowerShell 5.1）：
#   powershell -ExecutionPolicy Bypass -File scripts\run_editor.ps1 -Dev    # 页面走 Vite 5751
#   powershell -ExecutionPolicy Bypass -File scripts\run_editor.ps1         # 页面走 editor-ui/dist
#   # 工作区里的 gcc 写不了工作区外（受限令牌）时，工具链指到区外副本：
#   powershell -ExecutionPolicy Bypass -File scripts\run_editor.ps1 -ToolsRoot D:\Hust-CL-Exam-System\run\client\resources\tools
#
# -Dev 之前先起页面服务器：pnpm.cmd --filter @hust-exam/editor-ui dev

param(
  [switch]$Dev,
  [switch]$Wait,
  [string]$OutDir = 'D:\Hust-CL-Exam-System\run\editor',
  [string]$ElectronDir = 'D:\Hust-CL-Exam-System\run\_electron',
  # 工具链根；默认仓库 tools\。开发机上若工作区里的 exe 带受限令牌
  # （从工作区起的 gcc 只能写工作区内），要指到工作区外的副本，见文件头注释。
  [string]$ToolsRoot = ''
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

# 参考解 worker 依赖 runner-core 的 dist（语言包 / prelude 在包根，按磁盘读）
Write-Host '[build] runner-core'
& pnpm.cmd --filter '@hust-exam/runner-core' build
if ($LASTEXITCODE -ne 0) { throw 'runner-core 构建失败' }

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
# 工具链与语言包的位置显式告诉壳：打包态它们落在 <exe>\resources\ 下，
# 开发态指回仓库（worker 不按包根自己猜）。
# ⚠ 开发机若跑在 DSH 沙箱里：工作区里的 gcc 带受限令牌，写不了工作区外，
#   参考解生成会报 "Cannot create temporary file ... Permission denied"。
#   这时传 -ToolsRoot 指向工作区外的 MinGW 副本（打包出来的 client\resources\tools）。
if ($ToolsRoot -eq '') { $ToolsRoot = Join-Path $repo 'tools' }
$env:HUST_EXAM_TOOLS = $ToolsRoot
$env:HUST_EXAM_EDITOR_RUNNER_CORE = Join-Path $repo 'packages\runner-core'
Write-Host "[env] tools = $ToolsRoot"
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