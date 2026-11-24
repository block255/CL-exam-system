# ⚠️ 本文件必须以 UTF-8 BOM 保存（PowerShell 5.1 靠 BOM 才按 UTF-8 读中文）
#
# 把「开发测试版大包」压成一个 zip：解压后双击根目录的 start-console.cmd。
#
# 为什么单独一个脚本：大包 4.5 GB，做不成单文件安装器（NSIS/Inno 都有 2 GB 量级上限），
# 而它只给自己人用，压缩包最省事。`pack_dev_bundle.ps1` 负责组包，这里只负责打包，
# 不重复那 4.5 GB 的拷贝。
#
#   powershell -ExecutionPolicy Bypass -File scripts\pack_bundle_zip.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\pack_bundle_zip.ps1 -BundleDir D:\Hust-CL-Exam-System\run\hust-exam-dev -OutDir D:\Hust-CL-Exam-System\run
#   powershell -ExecutionPolicy Bypass -File scripts\pack_bundle_zip.ps1 -Name hust-exam-dev-20261124
#
# 产物：<OutDir>\<Name>.zip 与 <OutDir>\SHA256SUMS.txt（一行：哈希  文件名）

param(
  [string]$BundleDir = '',
  [string]$OutDir = '',
  [string]$Name = ''
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')

$runRoot = if ($env:HUST_EXAM_RUN) { $env:HUST_EXAM_RUN } else { 'D:\Hust-CL-Exam-System\run' }
if ($BundleDir -eq '') { $BundleDir = Join-Path $runRoot 'hust-exam-dev' }
$BundleDir = [IO.Path]::GetFullPath($BundleDir)
if (-not (Test-Path -LiteralPath (Join-Path $BundleDir '启动控制台.cmd')) -and -not (Test-Path -LiteralPath (Join-Path $BundleDir 'start-console.cmd'))) {
  throw "这不像是大包：$BundleDir 里没有 启动控制台.cmd（先用 pack_dev_bundle.ps1 组包）"
}
if ($OutDir -eq '') { $OutDir = Split-Path -Parent $BundleDir }
$OutDir = [IO.Path]::GetFullPath($OutDir)
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$stamp = Get-Date -Format 'yyyyMMdd-HHmm'
if ($Name -eq '') { $Name = "hust-exam-dev-$stamp" }
$zip = Join-Path $OutDir "$Name.zip"
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }

# 用系统自带的 bsdtar：它写 zip 走 libarchive，Zip64、长路径、>4 GB 都没问题；
# Compress-Archive 在几 GB 上又慢又吃内存，这里不用。
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
if (-not (Test-Path -LiteralPath $tar)) { throw "找不到 $tar（Windows 10 1803+ 自带）" }

$sizeMb = [math]::Round((Get-ChildItem -LiteralPath $BundleDir -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum / 1MB, 1)
Write-Host "[zip] 打包 $BundleDir（$sizeMb MB）→ $zip" -ForegroundColor Cyan
$sw = [Diagnostics.Stopwatch]::StartNew()
# 注意是 `*` 不是 `.`：`tar -C <目录> .` 会把条目名写成 `./xxx`，Windows 自带的
# 「提取压缩(zipped)文件夹」见到 `./` 前缀就判整包无效（解不开、也看不到内容）；
# 用 `*` 打出来的是 `xxx`，资源管理器、7-Zip、WinRAR 都能正常读。
& $tar -a -c -f $zip -C $BundleDir '*'
if ($LASTEXITCODE -ne 0) { throw "tar 退出码 $LASTEXITCODE" }
$sw.Stop()

$hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLower()
$sums = Join-Path $OutDir 'SHA256SUMS.txt'
# 文件名可能是中文（考试系统开发测试包-…），校验单必须是 UTF-8，写 ascii 会把中文变成 ?
[IO.File]::WriteAllText($sums, "$hash  $Name.zip`r`n", (New-Object Text.UTF8Encoding($false)))
$zipMb = [math]::Round((Get-Item -LiteralPath $zip).Length / 1MB, 1)

Write-Host ("[zip] 完成：{0}（{1} MB，用时 {2:N0} 秒）" -f $zip, $zipMb, $sw.Elapsed.TotalSeconds) -ForegroundColor Green
Write-Host "[zip] SHA256：$hash" -ForegroundColor Green
Write-Host "[zip] 校验清单位于：$sums" -ForegroundColor Green
Write-Host '[zip] 解压后双击 启动控制台.cmd。' -ForegroundColor Green
