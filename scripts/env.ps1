# ⚠️ 本文件必须以 UTF-8 BOM 保存（PowerShell 5.1 靠 BOM 才能正确读中文）
# 用法：在其它脚本里 ". (Join-Path $PSScriptRoot 'env.ps1')" 点源引入，或手动 dot-source。
#
# 背景（踩过的坑）：DSH 沙箱只给工作区写权限，npm 默认缓存/TEMP 都在
# C:\Users\... 下，写不进去会直接装包失败。所以一律重定向到工作区 _cache\。
# 另外 github.com 在本机被 hosts 劫持（S302 未开时不可达），Electron 二进制
# 必须走 npmmirror 镜像，否则 postinstall 卡死。

$ErrorActionPreference = 'Stop'

$RepoRoot = Split-Path -Parent $PSScriptRoot
$WorkspaceRoot = Split-Path (Split-Path $RepoRoot -Parent) -Parent
$CacheRoot = Join-Path $WorkspaceRoot '_cache'

$env:npm_config_cache = Join-Path $CacheRoot 'npm'
$env:TEMP = Join-Path $CacheRoot 'tmp'
$env:TMP = $env:TEMP
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
# @electron/get 的下载缓存默认落在 %LOCALAPPDATA%\electron（工作区外，沙箱建不了目录）
$env:electron_config_cache = Join-Path $CacheRoot 'electron'

foreach ($p in @($env:npm_config_cache, $env:electron_config_cache, $env:TEMP)) {
  if (-not (Test-Path -LiteralPath $p)) {
    New-Item -ItemType Directory -Force -Path $p | Out-Null
  }
}

Write-Host "[env] repo      = $RepoRoot"
Write-Host "[env] npm cache = $env:npm_config_cache"
Write-Host "[env] TEMP      = $env:TEMP"
