# ⚠️ 本文件必须以 UTF-8 BOM 保存
# 开发入口：scripts\dev.cmd 或 powershell -File scripts\dev.ps1 -Target web
param(
  [ValidateSet('web', 'engine', 'desktop', 'install')]
  [string]$Target = 'web'
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')

switch ($Target) {
  'install' { & pnpm.cmd install }
  'web'     { & pnpm.cmd --filter '@hust-exam/app' dev }
  'engine'  { & pnpm.cmd --filter '@hust-exam/engine' dev }
  'desktop' { & pnpm.cmd --filter '@hust-exam/desktop' dev }
}
