# ⚠️ 本文件必须以 UTF-8 BOM 保存
#
# 清掉大包里的**使用数据**：场次、提交、判题记录、编辑器草稿、管理端 profile、日志、站点配置。
# 包只发程序，数据由各程序第一次运行时自己建。
#
#   powershell -ExecutionPolicy Bypass -File scripts\clean_bundle_data.ps1 -Bundle D:\Hust-CL-Exam-System\run\hust-exam-dev
#
# 做法是**移走**而不是删：统一挪到 `<仓库>\_cache\bundle-data-backup\<时间戳>\<程序>\`，
# 需要找回测试场次时去那里。清完再扫一遍，发现禁用文件就抛错（让打包失败）。

param(
  [Parameter(Mandatory = $true)][string]$Bundle,
  [string]$BackupRoot = ''
)

$ErrorActionPreference = 'Stop'
$Bundle = [IO.Path]::GetFullPath($Bundle)
if (-not (Test-Path -LiteralPath $Bundle)) { throw "找不到大包：$Bundle" }

$repo = Split-Path -Parent $PSScriptRoot
if ($BackupRoot -eq '') { $BackupRoot = Join-Path $repo '_cache\bundle-data-backup' }
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = Join-Path $BackupRoot $stamp
New-Item -ItemType Directory -Force -Path $backup | Out-Null

# 这些目录/文件是运行期产物，一律不进包
$runtimeItems = @(
  'server\data',
  'server\profile',
  'grader\data',
  'editor\data',
  'console\profile',
  'console\run-check.log',
  # 检查更新的下载物（安装包 + ready.json）：只有点过「检查更新」才会出现，
  # 但它是**这台机器**的下载缓存，一个 200 MB 的安装包进大包毫无意义
  'client\updates',
  'client-debug\updates',
  'editor\updates',
  'server\updates',
  'grader\updates'
)

$moved = 0
foreach ($rel in $runtimeItems) {
  $full = Join-Path $Bundle $rel
  if (-not (Test-Path -LiteralPath $full)) { continue }
  $dest = Join-Path $backup $rel
  $destParent = Split-Path -Parent $dest
  New-Item -ItemType Directory -Force -Path $destParent | Out-Null
  Move-Item -LiteralPath $full -Destination $dest -Force
  Write-Host "[clean] 移出 $rel" -ForegroundColor Yellow
  $moved += 1
}

# 任何位置的日志、站点配置、场次文件都不该在包里
$forbiddenNames = @('run.json', 'admin-token.txt', 'client.json', 'server.json', '*.log')
$found = @()
foreach ($pattern in $forbiddenNames) {
  $hits = Get-ChildItem -LiteralPath $Bundle -Recurse -File -Filter $pattern -ErrorAction SilentlyContinue
  foreach ($hit in $hits) { $found += $hit.FullName.Replace($Bundle + '\', '') }
}
foreach ($dirName in @('submissions', 'receipts', 'sessions')) {
  $hits = Get-ChildItem -LiteralPath $Bundle -Recurse -Directory -Filter $dirName -ErrorAction SilentlyContinue
  foreach ($hit in $hits) { $found += $hit.FullName.Replace($Bundle + '\', '') + '\' }
}

if ($found.Count -gt 0) {
  Write-Host '[clean] 包内仍有使用数据：' -ForegroundColor Red
  foreach ($item in ($found | Select-Object -Unique)) { Write-Host "  · $item" -ForegroundColor Red }
  throw '大包含使用数据，不能发（见上）'
}

Write-Host "[clean] 完成：移出 $moved 项 → $backup" -ForegroundColor Green
