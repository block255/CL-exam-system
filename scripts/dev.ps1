# ⚠️ 本文件必须以 UTF-8 BOM 保存
#
# 开发入口：scripts\dev.cmd <目标>
# 目标清单来自 scripts\console\processes.json（**唯一事实源**，控制台也读它），
# 所以命令行与控制台不可能出现"一边能起、一边起不来"。
param(
  [ValidateSet('web', 'engine', 'server', 'desktop', 'console', 'install', 'list')]
  [string]$Target = 'web'
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')

$repo = Split-Path -Parent $PSScriptRoot
# 开发机默认值（绿色目录在工作区外）；换机器用 $env:HUST_EXAM_RUN 指定
$runRoot = if ($env:HUST_EXAM_RUN) { $env:HUST_EXAM_RUN } else { 'D:\Hust-CL-Exam-System\run' }

# 装依赖：不读清单
if ($Target -eq 'install') {
  $env:CI = 'true'
  & pnpm.cmd install
  exit $LASTEXITCODE
}

# 控制台后端：它自己也读清单
if ($Target -eq 'console') {
  & node (Join-Path $PSScriptRoot 'console\server.ts')
  exit $LASTEXITCODE
}

# 桌面壳（客户端 Electron）：package.json 里的 dev:desktop
if ($Target -eq 'desktop') {
  & pnpm.cmd run dev:desktop
  exit $LASTEXITCODE
}

$manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'console\processes.json') -Raw -Encoding UTF8 | ConvertFrom-Json

if ($Target -eq 'list') {
  Write-Host ''
  Write-Host '清单来源：scripts\console\processes.json'
  $manifest.processes | Where-Object { $_.script } |
    Select-Object id, name, script, port, @{n = '说明'; e = { $_.hint } } |
    Format-Table -AutoSize
  Write-Host '另有：console（控制台后端）、desktop（客户端桌面壳）、install、list'
  exit 0
}

$def = $manifest.processes | Where-Object { $_.id -eq $Target } | Select-Object -First 1
if (-not $def -or -not $def.script) {
  Write-Host "没有这个目标：$Target（用 dev.cmd list 看清单）" -ForegroundColor Yellow
  exit 1
}

# 清单里的环境变量与路径占位符跟控制台保持同一套展开规则
if ($def.env) {
  foreach ($prop in $def.env.PSObject.Properties) {
    $value = $prop.Value.Replace('${REPO}', $repo).Replace('${RUN}', $runRoot)
    [Environment]::SetEnvironmentVariable($prop.Name, $value)
  }
}

Write-Host "[dev] $($def.name) → pnpm run $($def.script)" -ForegroundColor Cyan
& pnpm.cmd run $def.script
exit $LASTEXITCODE
