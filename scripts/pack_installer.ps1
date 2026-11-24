# ⚠️ 本文件必须以 UTF-8 BOM 保存（PowerShell 5.1 靠 BOM 才按 UTF-8 读中文）
#
# 打「安装器」：把一个产品的绿色目录整棵树压进 NSIS，出一个 Setup.exe。
#
#   powershell -ExecutionPolicy Bypass -File scripts\pack_installer.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\pack_installer.ps1 -SkipBuild      # 复用已有 dist-client，只重压安装器
#   powershell -ExecutionPolicy Bypass -File scripts\pack_installer.ps1 -PayloadDir <目录>  # 调试：拿一个小目录当载荷
#
# 产物：<仓库>\dist\<产品>\<版本>\CL-Exam-System-<产品>-Setup-<版本>.exe + SHA256SUMS.txt
# 规格：notes\design\安装与更新\安装器.md、安装器界面.md
#
# 编译器是**工作区级**工具：<工作区>\NSIS\makensis.exe（不在本仓库里）。
# 载荷一律整棵树照搬，不"精选文件"——服务端靠 start-admin.cmd 判断绿色目录。

param(
  [ValidateSet('client', 'editor', 'grader', 'server')][string]$Product = 'client',
  [switch]$SkipBuild,
  [string]$PayloadDir = '',
  [string]$OutDir = '',
  [string]$NsisPath = '',
  [switch]$SkipHeader,
  # 跳过"拷贝一份干净载荷"这一步（仅当载荷里没有 icacls 授权过的工具链时可用）
  [switch]$NoStage
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')

$repo = Split-Path -Parent $PSScriptRoot
$workspace = Split-Path (Split-Path $repo -Parent) -Parent
# 绿色目录根：跟其它打包脚本一样，可用 HUST_EXAM_RUN 覆盖
$runRoot = if ($env:HUST_EXAM_RUN) { $env:HUST_EXAM_RUN } else { 'D:\Hust-CL-Exam-System\run' }
# pack_*.ps1 里的 pnpm / vite 按"当前目录"找 package.json，所以先站到仓库根
Set-Location -LiteralPath $repo

# ── 产品差异表（加产品就在这里加一行，nsi 不用改）──────────
# ExeRel = 装完之后入口 exe 相对安装目录的路径（服务端在 runtime\ 下）
# PayloadInRun = 载荷是放在绿色目录根（run\）还是仓库里（dist-client）
$products = @{
  client = @{
    Cap = 'Client'; Display = '学生客户端'; Exe = 'HUST-Exam-Client.exe'; ExeRel = 'HUST-Exam-Client.exe'
    VersionFile = 'desktop\package.json'; Payload = 'dist-client'; PayloadInRun = $false
    PackScript = 'pack_client.ps1'; PackArgs = @{ CopyTools = $true }; Icon = 'client.ico'
  }
  editor = @{
    Cap = 'Editor'; Display = '试卷编辑器'; Exe = 'HUST-Exam-Editor.exe'; ExeRel = 'HUST-Exam-Editor.exe'
    VersionFile = 'editor-shell\package.json'; Payload = 'editor-dist'; PayloadInRun = $true
    PackScript = 'pack_editor.ps1'; PackArgs = @{}; Icon = 'editor.ico'
  }
  grader = @{
    Cap = 'Grader'; Display = '判题器'; Exe = 'HUST-Exam-Grader.exe'; ExeRel = 'HUST-Exam-Grader.exe'
    VersionFile = 'grader-shell\package.json'; Payload = 'grader-dist'; PayloadInRun = $true
    PackScript = 'pack_grader.ps1'; PackArgs = @{}; Icon = 'grader.ico'
  }
  server = @{
    Cap = 'Server'; Display = '服务端'; Exe = 'HUST-Exam-Admin.exe'; ExeRel = 'runtime\HUST-Exam-Admin.exe'
    VersionFile = 'admin-shell\package.json'; Payload = 'admin'; PayloadInRun = $true
    PackScript = 'pack_admin.ps1'; PackArgs = @{ NoShortcut = $true }; Icon = 'admin.ico'
  }
}
if (-not $products.ContainsKey($Product)) { throw "还没有 $Product 的打包配置" }
$spec = $products[$Product]

function Step([string]$text) { Write-Host "`n[installer] $text" -ForegroundColor Cyan }

# ── 版本：唯一来源是壳的 package.json ──────────────────────
$versionFile = Join-Path $repo $spec.VersionFile
if (-not (Test-Path -LiteralPath $versionFile)) { throw "找不到版本来源：$versionFile" }
$version = (Get-Content -LiteralPath $versionFile -Encoding UTF8 | ConvertFrom-Json).version
if ([string]::IsNullOrWhiteSpace($version)) { throw "$versionFile 里没有 version" }
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "版本号不是 major.minor.patch：$version" }

# ── 载荷 ───────────────────────────────────────────────────
if ($PayloadDir -ne '') {
  $payload = [IO.Path]::GetFullPath($PayloadDir)
  Step "载荷（外部指定）：$payload"
} else {
  if (-not $SkipBuild) {
    Step "先打绿色目录（$($spec.PackScript)）"
    # ★ 开关必须用**哈希式** splat。数组式会让 `-CopyTools` 绑到第一个位置参数 $OutDir 上：
    #   @('-CopyTools') 实测把载荷打进了仓库根的 .-CopyTools\` 目录，而安装器又拿旧的 dist-client 去打包
    #   （2026-11-25 踩到：客户端安装包里的 main.cjs 还是前一天 21:57 的）。
    $packArgs = @{}
    foreach ($k in $spec.PackArgs.Keys) { $packArgs[$k] = $spec.PackArgs[$k] }
    & (Join-Path $PSScriptRoot $spec.PackScript) @packArgs
    if ($LASTEXITCODE -ne 0) { throw "$($spec.PackScript) 退出码 $LASTEXITCODE" }
  } else {
    Step '复用已有绿色目录（-SkipBuild）'
  }
  $payloadRoot = if ($spec.PayloadInRun) { $runRoot } else { $repo }
  $payload = Join-Path $payloadRoot $spec.Payload
}
if (-not (Test-Path -LiteralPath (Join-Path $payload $spec.ExeRel))) {
  throw "载荷不对：$payload 里没有 $($spec.ExeRel)（先打绿色目录，或检查 -PayloadDir）"
}

# ── 使用数据 / 运行日志 / 绝对路径快捷方式：一律不进包 ───────────
# 挪走（不删）到 _cache\installer\payload-clean\<时间戳>\，然后再确认一遍真的没有了。
# 服务端最容易踩：run\admin 里会有 data\（场次 + 学生提交 + admin-token）、profile\（日志）、
# 还有 pack_admin 生成的 .lnk（存的是开发机绝对路径）。
$junkDirs = @('data', 'profile', 'client.json', 'updates', 'sessions')
$junkFiles = @('*.lnk', '*.log', '*.out', '*.err')
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$park = Join-Path $repo "_cache\installer\payload-clean\$stamp"
$moved = @()
foreach ($pat in $junkFiles) {
  foreach ($f in @(Get-ChildItem -LiteralPath $payload -Force -Filter $pat -ErrorAction SilentlyContinue)) {
    New-Item -ItemType Directory -Force -Path $park | Out-Null
    Move-Item -LiteralPath $f.FullName -Destination (Join-Path $park $f.Name) -Force
    $moved += $f.Name
  }
}
foreach ($name in $junkDirs) {
  $p = Join-Path $payload $name
  if (Test-Path -LiteralPath $p) {
    New-Item -ItemType Directory -Force -Path $park | Out-Null
    Move-Item -LiteralPath $p -Destination (Join-Path $park $name) -Force
    $moved += $name
  }
}
if ($moved.Count -gt 0) {
  Step ("清出 {0} 项使用数据/日志/快捷方式 → {1}" -f $moved.Count, $park)
  Write-Host ("           " + ($moved -join '、'))
}
foreach ($pat in $junkFiles + $junkDirs) {
  $hit = @(Get-ChildItem -LiteralPath $payload -Force -Filter $pat -ErrorAction SilentlyContinue)
  if ($hit.Count -gt 0) { throw "载荷里还有 ${pat}：$($hit[0].FullName) —— 不能进安装包" }
}

$stat = Get-ChildItem -LiteralPath $payload -Recurse -File | Measure-Object Length -Sum
$mb = [math]::Round($stat.Sum / 1MB, 1)
$kb = [int][math]::Round($stat.Sum / 1KB, 0)
Step ("载荷 {0}：{1:N1} MB / {2} 个文件" -f $payload, $mb, $stat.Count)

# ── 编译前先原样拷一份（换一套 ACL）────────────────────────
# pack_client 会给 resources\tools\mingw 加一条"容器身份只读"的 ACE；带这条 ACE 的目录
# makensis 枚举不了（实测：整棵 mingw 6761 个文件被静默跳过，装出来的包少 900 MB，
# 而同样的文件拷一份到别处就能编）。所以编译用干净副本，编完就删。
$buildPayload = $payload
if (-not $NoStage) {
  $stage = Join-Path $repo '_cache\installer\payload-stage'
  Step "编译用副本：$stage（规避工具链上的容器授权 ACE，约 1 GB，几十秒）"
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $stage | Out-Null
  $swCopy = [Diagnostics.Stopwatch]::StartNew()
  Copy-Item -Path (Join-Path $payload '*') -Destination $stage -Recurse -Force
  $swCopy.Stop()
  $stageCount = (Get-ChildItem -LiteralPath $stage -Recurse -File | Measure-Object).Count
  if ($stageCount -ne $stat.Count) {
    throw "拷贝不完整：载荷 $($stat.Count) 个文件，副本只有 $stageCount 个"
  }
  Step ("副本就绪：{0:N0} 个文件，{1:N0} 秒" -f $stageCount, $swCopy.Elapsed.TotalSeconds)
  $buildPayload = $stage
}

# ── 输出位置：dist\<产品>\<版本>\ ──────────────────────────
if ($OutDir -eq '') { $OutDir = Join-Path $repo "dist\$Product\$version" }
$OutDir = [IO.Path]::GetFullPath($OutDir)
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$setupName = "CL-Exam-System-$($spec.Cap)-Setup-$version.exe"
$setupPath = Join-Path $OutDir $setupName

# ── 编译器 ─────────────────────────────────────────────────
# NSIS 是**工作区外的共用工具**：D:\开发工具\NSIS\makensis.exe（环境变量 CL_EXAM_NSIS 可覆盖）。
# 放工作区外也顺带避开"工作区里的 exe 带受限令牌"这层坑。
# ★ 真正的坑在载荷那边：带容器授权 ACE 的 mingw 目录 makensis 枚举不了，见上面"编译用副本"。
if ($NsisPath -eq '') {
  $NsisPath = if ($env:CL_EXAM_NSIS) { $env:CL_EXAM_NSIS } else { 'D:\开发工具\NSIS\makensis.exe' }
}
if (-not (Test-Path -LiteralPath $NsisPath)) {
  throw "找不到 makensis：$NsisPath（共用工具在 D:\开发工具\NSIS，见 全局笔记\命名对照表.md）"
}
$nsisDir = Split-Path -Parent $NsisPath
$makensis = $NsisPath

# ── 头图（150×57）：装出来的向导左上角那块 ──────────────────
$cacheDir = Join-Path $repo '_cache\installer'
New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null
$headerBmp = Join-Path $cacheDir 'header.bmp'
if (-not $SkipHeader) {
  try {
    Add-Type -AssemblyName System.Drawing
    $bmp = New-Object System.Drawing.Bitmap 150, 57
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.Clear([System.Drawing.Color]::FromArgb(30, 36, 48))
    $font = New-Object System.Drawing.Font('Microsoft YaHei', 10, [System.Drawing.FontStyle]::Bold)
    $g.DrawString('CL 考试系统', $font, [System.Drawing.Brushes]::White, 8, 18)
    $g.Dispose()
    if (Test-Path -LiteralPath $headerBmp) { Remove-Item -LiteralPath $headerBmp -Force }
    $bmp.Save($headerBmp, [System.Drawing.Imaging.ImageFormat]::Bmp)
    $bmp.Dispose()
    Step "头图：$headerBmp"
  } catch {
    Write-Host "[installer] 头图生成失败（$($_.Exception.Message)），改用 NSIS 自带" -ForegroundColor Yellow
    $headerBmp = Join-Path $nsisDir 'Contrib\Graphics\Header\nsis3-metro.bmp'
  }
} else {
  $headerBmp = Join-Path $nsisDir 'Contrib\Graphics\Header\nsis3-metro.bmp'
}

# ── 编译 ───────────────────────────────────────────────────
$icon = Join-Path $repo ("assets\icons\" + $spec.Icon)
if (-not (Test-Path -LiteralPath $icon)) { throw "找不到图标：$icon" }

$defines = @(
  "/DPRODUCT_ID=$Product",
  "/DPRODUCT_CAP=$($spec.Cap)",
  "/DVERSION=$version",
  "/DVERSION4=$version.0",
  "/DDISPLAY_NAME=$($spec.Display)",
  "/DEXE_NAME=$($spec.Exe)",
  "/DEXE_REL=$($spec.ExeRel)",
  "/DPAYLOAD=$buildPayload",
  "/DOUTFILE=$setupPath",
  "/DESTIMATED_KB=$kb",
  "/DICON=$icon",
  "/DHEADER_BMP=$headerBmp"
)
$nsi = Join-Path $PSScriptRoot 'installer\installer.nsi'
if (-not (Test-Path -LiteralPath $nsi)) { throw "找不到脚本：$nsi" }

Step ("编译 $setupName（LZMA 压 {0:N0} MB，可能要几分钟）" -f $mb)
$sw = [Diagnostics.Stopwatch]::StartNew()
& $makensis /V2 /INPUTCHARSET UTF8 $defines $nsi
$code = $LASTEXITCODE
$sw.Stop()
if ($code -ne 0) { throw "makensis 退出码 $code" }
if (-not (Test-Path -LiteralPath $setupPath)) { throw "编译说成功，但没有产物：$setupPath" }

$setupMb = [math]::Round((Get-Item -LiteralPath $setupPath).Length / 1MB, 1)

# ── 内容校验：包里的"解压后总量 / 文件数"必须对得上载荷 ─────────────
# 只看体积靠不住（LZMA 能把 1 GB 压到 ~20%，漏掉 900 MB 也只掉到 ~14%，分不清）。
# 有 7-Zip（共用工具 D:\开发工具\7zip）就按内容验，没有就退化成体积下限。
$sevenZip = if ($env:CL_EXAM_7Z) { $env:CL_EXAM_7Z } else { 'D:\开发工具\7zip\7z.exe' }
if (Test-Path -LiteralPath $sevenZip) {
  $probe = & $sevenZip t $setupPath 2>&1
  $sizeText = ($probe | Select-String '^\s*Size:\s+(\d+)' | Select-Object -Last 1)
  $filesText = ($probe | Select-String '^\s*Files:\s+(\d+)' | Select-Object -Last 1)
  if (-not $sizeText) { throw "7-Zip 读不了产物：$setupPath" }
  $pkgBytes = [int64]([regex]::Match($sizeText.Line, '(\d+)').Groups[1].Value)
  $pkgFiles = [int]([regex]::Match($filesText.Line, '(\d+)').Groups[1].Value)
  # 包里比载荷多几个：uninstall.exe + NSIS 的 $PLUGINSDIR
  if ($pkgBytes -lt $stat.Sum) {
    throw ("包里解压后只有 {0:N1} MB，载荷是 {1:N1} MB —— 有文件没进去" -f ($pkgBytes/1MB), ($stat.Sum/1MB))
  }
  if ($pkgFiles -lt $stat.Count) {
    throw "包里只有 $pkgFiles 个文件，载荷是 $($stat.Count) 个 —— 有文件没进去"
  }
  Step ("内容校验通过：包内 {0:N0} 个文件 / 解压后 {1:N1} MB（载荷 {2:N0} 个 / {3:N1} MB）" -f $pkgFiles, ($pkgBytes/1MB), $stat.Count, ($stat.Sum/1MB))
} else {
  Write-Host "[installer] 没找到 7-Zip（D:\开发工具\7zip\7z.exe），只做体积下限检查" -ForegroundColor Yellow
  if ($mb -ge 50 -and $setupMb -lt ($mb * 0.1)) { throw "产物只有 $setupMb MB（载荷 $mb MB），明显不对" }
}

# ── 校验单 ─────────────────────────────────────────────────
$hash = (Get-FileHash -LiteralPath $setupPath -Algorithm SHA256).Hash.ToLower()
$sums = Join-Path $OutDir 'SHA256SUMS.txt'
[IO.File]::WriteAllText($sums, "$hash  $setupName`r`n", (New-Object Text.UTF8Encoding($false)))

# 编译副本用完就删（1 GB 级）
if ($buildPayload -ne $payload -and (Test-Path -LiteralPath $buildPayload)) {
  Remove-Item -LiteralPath $buildPayload -Recurse -Force
  Write-Host "[installer] 已删编译副本：$buildPayload"
}

Write-Host ""
Write-Host "[installer] 完成：$setupPath" -ForegroundColor Green
Write-Host ("[installer] {0:N1} MB（载荷 {1:N1} MB），用时 {2:N0} 秒" -f $setupMb, $mb, $sw.Elapsed.TotalSeconds) -ForegroundColor Green
Write-Host "[installer] SHA256：$hash" -ForegroundColor Green
Write-Host "[installer] 校验单：$sums" -ForegroundColor Green
