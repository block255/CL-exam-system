# ⚠️ 本文件必须以 UTF-8 BOM 保存
#
# 把 `references\图标稿件\02-*.svg` 渲染成多尺寸 PNG，并组装成 `.ico`，放进 `assets\icons\`。
#
# 为什么要在工作区外跑：Chromium（Electron）在工作区里初始化会因 ACL 直接崩（0x80000003）。
# 所以脚本先把渲染器复制到 `D:\Hust-CL-Exam-System\run\icon-gen\`，在那边启动 Electron；
# 渲染结果再拷回仓库的 `assets\icons\`（入库，打包与安装器都用它）。
#
#   powershell -ExecutionPolicy Bypass -File scripts\make_icons.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\make_icons.ps1 -Only client,grader
#
# 产物：
#   assets\icons\client.ico / client-512.png
#   assets\icons\admin.ico  / admin-512.png
#   assets\icons\editor.ico / editor-512.png
#   assets\icons\grader.ico / grader-512.png
#   assets\icons\console.ico/ console-512.png

param(
  [string[]]$Only = @(),
  [string]$OutDir = ''
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')

$repo = Split-Path -Parent $PSScriptRoot
$runRoot = if ($env:HUST_EXAM_RUN) { $env:HUST_EXAM_RUN } else { 'D:\Hust-CL-Exam-System\run' }
if ($OutDir -eq '') { $OutDir = Join-Path $repo 'assets\icons' }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$sources = [ordered]@{
  client  = '02-客户端.svg'
  admin   = '02-服务端.svg'
  editor  = '02-试卷编辑器.svg'
  grader  = '02-判题器.svg'
  console = '02-开发控制台.svg'
}

# 渲染器与工作目录都放工作区外。
# **Electron 运行体也要整个拷出去**：exe 留在工作区里时，Chromium 初始化会直接崩
# （0x80000003 / -2147483645，实测），跟 cwd 无关，是工作区 ACL 的问题。
$work = Join-Path $runRoot 'icon-gen'
New-Item -ItemType Directory -Force -Path $work | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'icons\render.cjs') -Destination $work -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'icons\package.json') -Destination $work -Force

$electronHome = Join-Path $work 'electron'
$electron = Join-Path $electronHome 'electron.exe'
if (-not (Test-Path -LiteralPath $electron)) {
  $dist = Join-Path $repo 'node_modules\electron\dist'
  if (-not (Test-Path -LiteralPath (Join-Path $dist 'electron.exe'))) {
    throw "找不到 Electron：$dist（先跑 scripts\dev.cmd install）"
  }
  Write-Host "[icons] 首次运行：把 Electron 运行体拷到工作区外（约 250 MB）" -ForegroundColor Yellow
  if (Test-Path -LiteralPath $electronHome) { Remove-Item -LiteralPath $electronHome -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $electronHome | Out-Null
  Copy-Item -Path (Join-Path $dist '*') -Destination $electronHome -Recurse -Force
}

$renderOut = Join-Path $work 'out'
if (Test-Path -LiteralPath $renderOut) { Remove-Item -LiteralPath $renderOut -Recurse -Force }
New-Item -ItemType Directory -Force -Path $renderOut | Out-Null

$sizes = '16,24,32,48,64,128,256'
$done = @()
foreach ($product in $sources.Keys) {
  if ($Only.Count -gt 0 -and $Only -notcontains $product) { continue }
  $svg = Join-Path $repo ('references\图标稿件\' + $sources[$product])
  if (-not (Test-Path -LiteralPath $svg)) { throw "找不到图标源：$svg" }

  Write-Host "[icons] $product ← $(Split-Path -Leaf $svg)" -ForegroundColor Cyan
  $electronArgs = @($work, "--svg=$svg", "--out=$renderOut", "--sizes=$sizes")
  & $electron @electronArgs | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "渲染失败（$product，退出码 $LASTEXITCODE）" }

  $baseName = [IO.Path]::GetFileNameWithoutExtension($svg)
  $ico = Join-Path $renderOut ($baseName + '.ico')
  $big = Join-Path $renderOut ($baseName + '-512.png')
  if (-not (Test-Path -LiteralPath $ico)) { throw "渲染器没产出 ico：$ico" }
  Copy-Item -LiteralPath $ico -Destination (Join-Path $OutDir "$product.ico") -Force
  if (Test-Path -LiteralPath $big) { Copy-Item -LiteralPath $big -Destination (Join-Path $OutDir "$product-512.png") -Force }
  $done += $product
}

Write-Host ''
foreach ($product in $done) {
  $ico = Join-Path $OutDir "$product.ico"
  $kb = [math]::Round((Get-Item -LiteralPath $ico).Length / 1KB, 1)
  Write-Host ("  {0,-8} {1,7} KB  {2}" -f $product, $kb, $ico) -ForegroundColor Green
}
Write-Host "[icons] 完成：$($done.Count) 个图标 → $OutDir" -ForegroundColor Green
