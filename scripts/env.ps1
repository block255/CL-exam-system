# ⚠️ 本文件必须以 UTF-8 BOM 保存（PowerShell 5.1 靠 BOM 才能正确读中文）
# 用法：在其它脚本里 ". (Join-Path $PSScriptRoot 'env.ps1')" 点源引入，或手动 dot-source。
#
# 背景：DSH 沙箱只给工作区写权限，npm 默认缓存 / TEMP 都在 C:\Users\... 下，写不进去会直接装包失败。
# 位置按"几个项目用"分：跨项目的放工作区根（临时缓存\、tmp\），本项目私有的放 依赖仓库\。
# 另外 github.com 在本机被 hosts 劫持（S302 未开时不可达），Electron 二进制必须走 npmmirror 镜像。

$ErrorActionPreference = 'Stop'

$RepoRoot      = Split-Path -Parent $PSScriptRoot
$WorkspaceRoot = Split-Path (Split-Path $RepoRoot -Parent) -Parent
$TmpRoot       = Join-Path $WorkspaceRoot 'tmp'      # 工作区唯一的 ASCII 临时区（mingw 写不了中文路径）
$DepRoot       = Join-Path $RepoRoot '依赖仓库'      # 本项目私有：npm / electron 下载缓存、pnpm store

$env:TEMP  = $TmpRoot
$env:TMP   = $TmpRoot
$env:npm_config_cache = Join-Path $DepRoot 'npm'
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
$env:electron_config_cache = Join-Path $DepRoot 'electron'

# 只有 TEMP 必须预先存在；依赖仓库按需创建，不留空壳
if (-not (Test-Path -LiteralPath $TmpRoot)) {
  New-Item -ItemType Directory -Force -Path $TmpRoot | Out-Null
}

Write-Host "[env] repo     = $RepoRoot"
Write-Host "[env] TEMP     = $env:TEMP"
Write-Host "[env] 依赖仓库 = $DepRoot"