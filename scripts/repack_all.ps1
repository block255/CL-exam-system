# ⚠️ 本文件必须以 UTF-8 BOM 保存（PowerShell 5.1 靠 BOM 才能正确读中文）
#
# 一键重打：runner-host → 四个绿色目录 → 四个安装器 → 开发测试版大包 → zip。
#
# 用途：一次改完代码后要把"能发给别人的东西"全部刷新（2026-11-25 反馈批之后就靠它）。
# 每一步都调用已有的 pack_*.ps1，**不复制任何打包逻辑**；这里只负责顺序、计时、失败即停与汇总。
#
#   powershell -ExecutionPolicy Bypass -File scripts\repack_all.ps1 -Preview       # 只看计划，不动手
#   powershell -ExecutionPolicy Bypass -File scripts\repack_all.ps1 -Version 0.2.4 # 抬版本 + 全量重打（约 1 小时）
#   powershell -ExecutionPolicy Bypass -File scripts\repack_all.ps1 -Only green    # 只打四个绿色目录
#   powershell -ExecutionPolicy Bypass -File scripts\repack_all.ps1 -Only installers -SkipBump
#   powershell -ExecutionPolicy Bypass -File scripts\repack_all.ps1 -Only bundle -ZipName 考试系统开发测试包-20261126
#
# 前置：
#   - 目标程序全部关掉（判题器/客户端/编辑器/管理端在跑时，文件被占用，打包会失败或打旧产物）
#   - NSIS 在 <工作区>\..\开发工具\NSIS\makensis.exe（环境变量 CL_EXAM_NSIS 可覆盖）—— 只有 installers 阶段需要
#   - 磁盘：大包 ~4.6 GB + zip ~1.6 GB + 安装器 ~0.7 GB，临时目录会再多一份载荷
#
# 产物：
#   dist-client\                       客户端绿色目录（仓库内，Electron 约定）
#   <run>\grader-dist\  <run>\editor-dist\  <run>\admin\     判题器 / 编辑器 / 管理端绿色目录
#   dist\<产品>\<版本>\CL-Exam-System-<产品>-Setup-<版本>.exe + SHA256SUMS.txt
#   <run>\hust-exam-dev\ + dist\dev\考试系统开发测试包-<日期>.zip + SHA256SUMS.txt

param(
  # 目标版本号：给了就写进四个壳的 package.json（**只改不提交**，脚本末尾会提醒你提交）
  [string]$Version = '',
  # all = green + installers + bundle；green / installers / bundle 可以只跑一段
  [ValidateSet('all', 'green', 'installers', 'bundle')][string]$Only = 'all',
  [switch]$SkipBump,
  [switch]$Preview,
  # 大包 zip 的名字（空 = 考试系统开发测试包-<yyyyMMdd>）
  [string]$ZipName = '',
  # 大包输出位置（默认 <run>\hust-exam-dev）
  [string]$BundleDir = '',
  # 绿色目录根（默认 D:\Hust-CL-Exam-System\run；换机器用环境变量 HUST_EXAM_RUN 或这个参数）
  [string]$RunRoot = ''
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')

$repo = Split-Path -Parent $PSScriptRoot
$workspace = Split-Path (Split-Path $repo -Parent) -Parent
if ($RunRoot -eq '') { $RunRoot = if ($env:HUST_EXAM_RUN) { $env:HUST_EXAM_RUN } else { 'D:\Hust-CL-Exam-System\run' } }
$RunRoot = [IO.Path]::GetFullPath($RunRoot)
if ($BundleDir -eq '') { $BundleDir = Join-Path $RunRoot 'hust-exam-dev' }
$BundleDir = [IO.Path]::GetFullPath($BundleDir)
$stamp = Get-Date -Format 'yyyyMMdd-HHmm'
$logDir = Join-Path $repo '打包暂存\日志\repack'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir "repack-$stamp.log"
$report = New-Object System.Collections.Generic.List[object]

$shells = @('desktop', 'admin-shell', 'editor-shell', 'grader-shell')

function Step([string]$text) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  Write-Host "`n[repack] $text" -ForegroundColor Cyan
  return $sw
}
function Done($sw, [string]$name, [switch]$Failed) {
  $sw.Stop()
  $sec = [math]::Round($sw.Elapsed.TotalSeconds, 1)
  $state = if ($Failed) { '失败' } else { '完成' }
  Write-Host ("[repack] {0} {1}（{2:N1}s）" -f $state, $name, $sec) -ForegroundColor ($(if ($Failed) { 'Red' } else { 'Green' }))
  $report.Add([pscustomobject]@{ 步骤 = $name; 状态 = $state; 秒 = $sec })
  return $sec
}
function RunPack([string]$script, [hashtable]$args2) {
  # 打包脚本都是"出错就 throw"（$ErrorActionPreference=Stop），这里不读 $LASTEXITCODE：
  # PowerShell 脚本本身不设它，读到的是上一条外部命令留下的旧值，会误判失败。
  & (Join-Path $PSScriptRoot $script) @args2
}

# ── 计划（-Plan 只打印，不执行）────────────────────────────────
$doGreen = $Only -in @('all', 'green')
$doInstallers = $Only -in @('all', 'installers')
$doBundle = $Only -in @('all', 'bundle')
$bump = ($Version -ne '') -and (-not $SkipBump)

Write-Host '════════ 重打计划 ════════' -ForegroundColor Yellow
Write-Host ("  仓库     {0}" -f $repo)
Write-Host ("  绿色目录 {0}" -f $RunRoot)
Write-Host ("  大包     {0}" -f $BundleDir)
if ($bump) { Write-Host ("  版本号   → {0}（四个壳 package.json）" -f $Version) -ForegroundColor Yellow }
$steps = @()
if ($doGreen) {
  $steps += '1. 客户端绿色目录（-CopyTools，含 runner-host 重编）'
  $steps += '2. 判题器绿色目录（含 MinGW/Python + runner-host）'
  $steps += '3. 试卷编辑器绿色目录'
  $steps += '4. 考试服务管理端绿色目录'
}
if ($doInstallers) {
  $steps += '5. 四个安装器（client / grader / editor / server，复用上面的绿色目录）'
}
if ($doBundle) {
  $steps += '6. 开发测试版大包（会再打一遍 console/client/client-debug/server/editor/grader）'
  $steps += '7. 大包 zip + SHA256SUMS'
}
$i = 1
foreach ($line in $steps) { Write-Host ("  {0}" -f $line) }
Write-Host '  预计 35–60 分钟（实测：大包约 3.5 分钟、zip 422 秒；磁盘慢的话更久）；日志写到 打包暂存\日志\repack\' -ForegroundColor DarkGray
if ($Preview) { Write-Host "`n[repack] -Preview：只看计划，未执行任何命令。" -ForegroundColor Yellow; exit 0 }

# ── 前置检查 ─────────────────────────────────────────────────
Step '前置检查' | Out-Null
$running = @('HUST-Exam-Grader', 'HUST-Exam-Client', 'HUST-Exam-Editor', 'HUST-Exam-Admin', 'HUST-Exam-Client-Debug') |
  Where-Object { Get-Process -Name $_ -ErrorAction SilentlyContinue }
if ($running.Count -gt 0) {
  throw ("这些程序还在跑，先全部关掉再打包：" + ($running -join '、'))
}
if ($doInstallers) {
  $nsis = if ($env:CL_EXAM_NSIS) { $env:CL_EXAM_NSIS } else { 'D:\开发工具\NSIS\makensis.exe' }
  if (-not (Test-Path -LiteralPath $nsis)) { throw "找不到 makensis：$nsis（装 installers 阶段需要）" }
}
$drive = (Get-Item -LiteralPath $RunRoot -ErrorAction SilentlyContinue).PSDrive.Name
if ($drive) {
  $freeGb = [math]::Round((Get-PSDrive -Name $drive).Free / 1GB, 1)
  Write-Host ("[repack] {0}: 剩余 {1} GB（大包+zip+安装器约需 8 GB）" -f $drive, $freeGb) -ForegroundColor DarkGray
  if ($freeGb -lt 8 -and $doBundle) { Write-Warning "剩余空间偏紧：$freeGb GB，大包+zip 可能写不下" }
}
Write-Host '[repack] 前置检查通过' -ForegroundColor Green

$transcribing = $true
Start-Transcript -Path $log | Out-Null
$failed = $null
try {
  # ── 版本号 ─────────────────────────────────────────────────
  if ($bump) {
    $sw = Step "抬版本号 → $Version（四个壳）"
    foreach ($dir in $shells) {
      $file = Join-Path $repo "$dir\package.json"
      if (-not (Test-Path -LiteralPath $file)) { throw "缺少版本文件：$file" }
      $text = [IO.File]::ReadAllText($file, [Text.Encoding]::UTF8)
      $replacement = '${1}' + $Version + '${2}'
      $next = [regex]::Replace($text, '("version"\s*:\s*")[^"]+(")', $replacement, 1)
      if ($next -eq $text) { throw "$file 里没找到 version 字段" }
      [IO.File]::WriteAllText($file, $next, (New-Object Text.UTF8Encoding($false)))
    }
    Done $sw "版本号 → $Version"
    Write-Host '[repack] 版本号改完了：**先提交再打**（打出来的包会自报这个版本）' -ForegroundColor Yellow
  }

  # ── 绿色目录 ───────────────────────────────────────────────
  if ($doGreen) {
    $sw = Step '1/7 客户端绿色目录（dist-client，工具链真拷贝）'
    RunPack 'pack_client.ps1' @{ CopyTools = $true }
    Done $sw '客户端绿色目录'

    $sw = Step '2/7 判题器绿色目录（grader-dist）'
    RunPack 'pack_grader.ps1' @{}
    Done $sw '判题器绿色目录'

    $sw = Step '3/7 试卷编辑器绿色目录（editor-dist）'
    RunPack 'pack_editor.ps1' @{}
    Done $sw '编辑器绿色目录'

    $sw = Step '4/7 管理端绿色目录（admin）'
    RunPack 'pack_admin.ps1' @{ NoShortcut = $true }
    Done $sw '管理端绿色目录'
  }

  # ── 安装器 ─────────────────────────────────────────────────
  if ($doInstallers) {
    foreach ($product in @('client', 'grader', 'editor', 'server')) {
      $sw = Step "5/7 安装器：$product（复用绿色目录，-SkipBuild）"
      RunPack 'pack_installer.ps1' @{ Product = $product; SkipBuild = $true }
      Done $sw "安装器 $product"
    }
  }

  # ── 大包 + zip ─────────────────────────────────────────────
  if ($doBundle) {
    $sw = Step '6/7 开发测试版大包（console / client / client-debug / server / editor / grader）'
    RunPack 'pack_dev_bundle.ps1' @{ OutDir = $BundleDir }
    Done $sw '开发测试版大包'

    $sw = Step '7/7 大包 zip'
    if ($ZipName -eq '') { $ZipName = '考试系统开发测试包-' + (Get-Date -Format 'yyyyMMdd') }
    RunPack 'pack_bundle_zip.ps1' @{ BundleDir = $BundleDir; OutDir = (Join-Path $repo 'dist\dev'); Name = $ZipName }
    Done $sw '大包 zip'
  }
} catch {
  $failed = $_
  Write-Host "`n[repack] 失败：$($_.Exception.Message)" -ForegroundColor Red
} finally {
  if ($transcribing) { Stop-Transcript | Out-Null }
}

# ── 汇总 ─────────────────────────────────────────────────────
Write-Host "`n════════ 汇总 ════════" -ForegroundColor Yellow
if ($report.Count -eq 0) { Write-Host '  没有任何步骤跑完' -ForegroundColor Red }
foreach ($row in $report) {
  $mark = if ($row.状态 -eq '完成') { '✓' } else { '✗' }
  Write-Host ("  {0} {1,-22} {2,8:N1}s" -f $mark, $row.步骤, $row.秒)
}
$total = ($report | Measure-Object -Property 秒 -Sum).Sum
Write-Host ("  合计 {0:N1} 分钟" -f ($total / 60)) -ForegroundColor Cyan
Write-Host "  日志：$log"

# 产物清点（能算就算，缺了不报错）
Write-Host "`n════════ 产物 ════════" -ForegroundColor Yellow
$artifacts = @()
if ($doInstallers) {
  foreach ($product in @('client', 'grader', 'editor', 'server')) {
    $dir = Join-Path $repo "dist\$product"
    if (Test-Path -LiteralPath $dir) {
      $latest = Get-ChildItem -LiteralPath $dir -Directory | Sort-Object LastWriteTime -Descending | Select-Object -First 1
      if ($latest) { $artifacts += @(Get-ChildItem -LiteralPath $latest.FullName -Filter '*.exe' -File -ErrorAction SilentlyContinue) }
    }
  }
}
if ($doBundle) {
  $artifacts += @(Get-ChildItem -LiteralPath (Join-Path $repo 'dist\dev') -Filter '*.zip' -File -ErrorAction SilentlyContinue)
}
foreach ($file in $artifacts) {
  Write-Host ("  {0,-62} {1,8:N1} MB" -f $file.Name, ($file.Length / 1MB))
}
foreach ($dir in @((Join-Path $repo 'dist-client'), (Join-Path $RunRoot 'grader-dist'), (Join-Path $RunRoot 'editor-dist'), (Join-Path $RunRoot 'admin'), $BundleDir)) {
  if (Test-Path -LiteralPath $dir) {
    $mb = [math]::Round(((Get-ChildItem -LiteralPath $dir -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum) / 1MB, 1)
    Write-Host ("  {0,-62} {1,8:N1} MB" -f $dir, $mb)
  }
}

Write-Host "`n════════ 收尾 ════════" -ForegroundColor Yellow
Write-Host '  1) 版本号若抬过：git add 四个 package.json + 提交'
Write-Host '  2) 装一个安装器验一遍（沙箱预检应过）——重点看判题器「开始批改」不再红'
Write-Host '  3) 更新 notes\handover 快照与 notes\README 日期'
Write-Host '  4) 才谈发布（tag/Release 只在用户确认后做，见全局《开发守则》§六.7）'

if ($failed) { exit 1 }
Write-Host "`n[repack] 全部完成。" -ForegroundColor Green
