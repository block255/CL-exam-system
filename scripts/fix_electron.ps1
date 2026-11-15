# ⚠️ 本文件必须以 UTF-8 BOM 保存
#
# 用途：当 electron 的 postinstall 没能下载运行体时，用 references\ 里的官方 zip
#       直接补齐 dist\ + path.txt（离线、不依赖网络）。
#
# 什么时候需要：
#   1. DSH 沙箱里 pnpm 的 postinstall 会因 spawn EPERM 失败（命名管道被禁）
#   2. 机房/校园网环境懒得等 150 MB 下载
#   3. 想锁定 Electron 版本、只用本地那份 zip
#
#   powershell -ExecutionPolicy Bypass -File scripts\fix_electron.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\fix_electron.ps1 -Force

param([switch]$Force)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')

$repo = Split-Path -Parent $PSScriptRoot
$zip = Join-Path $repo 'references\Electron\electron-v45.2.3-win32-x64.zip'
if (-not (Test-Path -LiteralPath $zip)) {
  throw "找不到 Electron 发行包：$zip`n（references\ 是手工下载物，不入库）"
}

# 找 electron 包。本项目 nodeLinker=hoisted，包平铺在根 node_modules 下；
# 若哪天改回隔离布局（node_modules\.pnpm\electron@*），也一并兼容。
$candidates = @()
$flat = Join-Path $repo 'node_modules\electron'
if (Test-Path -LiteralPath (Join-Path $flat 'package.json')) { $candidates += $flat }

$pnpmDir = Join-Path $repo 'node_modules\.pnpm'
if (Test-Path -LiteralPath $pnpmDir) {
  $candidates += Get-ChildItem -LiteralPath $pnpmDir -Directory -Filter 'electron@*' |
    ForEach-Object { Join-Path $_.FullName 'node_modules\electron' } |
    Where-Object { Test-Path -LiteralPath (Join-Path $_ 'package.json') }
}

if (-not $candidates) { throw '在 node_modules 里找不到 electron 包：先跑 scripts\dev.cmd install' }
$pkgs = $candidates

foreach ($pkg in $pkgs) {
  $pkgVersion = (Get-Content -LiteralPath (Join-Path $pkg 'package.json') -Raw | ConvertFrom-Json).version
  $dist = Join-Path $pkg 'dist'
  $exe = Join-Path $dist 'electron.exe'

  if ((Test-Path -LiteralPath $exe) -and -not $Force) {
    Write-Host "[electron] 运行体已存在，跳过（要重解压加 -Force）：$dist"
    continue
  }

  Write-Host "[electron] 校验 references 里的版本 ..."
  $zipVersion = (& tar.exe -xzOf $zip version | Out-String).Trim()
  if ($zipVersion -ne $pkgVersion) {
    throw "版本不匹配：references 里是 $zipVersion，而 node_modules 里是 $pkgVersion。`n请下载 electron-v$pkgVersion-win32-x64.zip 放到 references\Electron\"
  }

  if (Test-Path -LiteralPath $dist) { Remove-Item -LiteralPath $dist -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $dist | Out-Null

  Write-Host "[electron] 解压到 $dist ..."
  & tar.exe -xf $zip -C $dist
  if ($LASTEXITCODE -ne 0) { throw "[electron] 解压失败（tar 退出码 $LASTEXITCODE）" }

  # electron 的 index.js 靠 path.txt 找可执行文件（install.js 正常跑时也是写这个）
  Set-Content -LiteralPath (Join-Path $pkg 'path.txt') -Value 'electron.exe' -NoNewline -Encoding ascii

  $ver = (& $exe --version | Out-String).Trim()
  Write-Host "[electron] OK：$ver"
}

Write-Host ''
Write-Host 'electron 运行体就绪。'
