# ⚠️ 本文件必须以 UTF-8 BOM 保存
#
# 打「开发测试版大包」：把现在能跑的程序装进一个文件夹，**解压到哪都能跑**。
#
#   powershell -ExecutionPolicy Bypass -File scripts\pack_dev_bundle.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\pack_dev_bundle.ps1 -OutDir C:\Temp\hust-exam-dev
#   powershell -ExecutionPolicy Bypass -File scripts\pack_dev_bundle.ps1 -SkipRuntime   # 复用运行时，只换应用
#   powershell -ExecutionPolicy Bypass -File scripts\pack_dev_bundle.ps1 -SkipBuild     # 复用前端产物
#
# 包内形状（现在是这六个目录）：
#
#   hust-exam-dev\
#   ├─ console\     控制台（壳 + 后端 + 页面）           ← pack_console.ps1
#   ├─ client\      客户端正常版（工具链**真拷贝**）      ← pack_client.ps1 -CopyTools
#   ├─ client-debug\ 客户端 debug 版（策略面板 + 退出全屏锁定）← pack_client.ps1 -CopyTools -Edition debug
#   ├─ server\      服务端（管理端壳 + 页面 + 后端）      ← pack_admin.ps1
#   ├─ editor\      试卷编辑器（壳 + 页面 + 参考解 worker + MinGW）← pack_editor.ps1
#   ├─ grader\      判题器（壳 + 页面 + worker + MinGW/Python + runner-host）← pack_grader.ps1
#   ├─ samples\     样卷与名单
#   ├─ 启动控制台.cmd
#   └─ README.txt
#
# 三条硬约定（见 notes\design\交付形态.md）：
#   1. 包里不出现本机路径 —— 自检会扫文本产物，有盘符就失败；
#   2. 不许放工作区内 —— 工作区 ACL 让 Chromium 启动即崩（0x80000003），本脚本会拦；
#   3. 不建快捷方式 —— `.lnk` 里存的是绝对路径，搬走就断；入口一律 `%~dp0` 的 .cmd。
#
# 重复打不会删 `server\data`（场次数据），只会覆盖程序文件。

param(
  [string]$OutDir = '',
  [switch]$SkipRuntime,
  [switch]$SkipBuild,
  [switch]$SkipSamples
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')

$repo = Split-Path -Parent $PSScriptRoot
# 开发机默认值（绿色目录在工作区外）；换机器用 $env:HUST_EXAM_RUN 或 -OutDir 指定
$runRoot = if ($env:HUST_EXAM_RUN) { $env:HUST_EXAM_RUN } else { 'D:\Hust-CL-Exam-System\run' }
if ($OutDir -eq '') { $OutDir = Join-Path $runRoot 'hust-exam-dev' }
$OutDir = [IO.Path]::GetFullPath($OutDir)

function Step([string]$text) { Write-Host "`n[bundle] $text" -ForegroundColor Cyan }
function Note([string]$text) { Write-Host "         $text" -ForegroundColor DarkGray }

# ── 0. 落点检查 ─────────────────────────────────────────
# 工作区里跑不了 GUI：根目录 ACL 会让 Chromium 在初始化阶段就崩（连日志都写不出来）。
$workspace = Split-Path (Split-Path $repo -Parent) -Parent
if ($OutDir.StartsWith($workspace, [StringComparison]::OrdinalIgnoreCase)) {
  throw "大包别打在工作区里：$OutDir`n工作区 ACL 会让 GUI 程序启动即崩（0x80000003）。换 -OutDir 到工作区外。"
}
if ($OutDir.TrimEnd('\') -eq $repo.TrimEnd('\')) { throw '大包不能就是仓库根。' }

$consoleDir = Join-Path $OutDir 'console'
$clientDir = Join-Path $OutDir 'client'
$clientDebugDir = Join-Path $OutDir 'client-debug'
$serverDir = Join-Path $OutDir 'server'
$editorDir = Join-Path $OutDir 'editor'
$graderDir = Join-Path $OutDir 'grader'
$samplesDir = Join-Path $OutDir 'samples'

$runtimeArg = @{}
if ($SkipRuntime) { $runtimeArg['SkipRuntime'] = $true }
$clientArg = @{}
if ($SkipBuild) { $clientArg['SkipBuild'] = $true }

Write-Host "[bundle] 目标 $OutDir"

# ── 1. 三个程序 ─────────────────────────────────────────
# 开关一律用**哈希式** splat：数组式会把 '-CopyTools' 这类字符串当成前一个参数的**值**
# （2026-11-19 实测：`& x.ps1 @('-OutDir','p','-CopyTools')` 里 $OutDir 变成 '-OutDir'，
#  产物写进了仓库里一个叫 `-OutDir\` 的目录，413 MB —— 是自检当场抓出来的）。
Step '1/5 控制台（壳 + 后端 + 页面）'
& (Join-Path $PSScriptRoot 'pack_console.ps1') -OutDir $consoleDir -NoShortcut @runtimeArg

Step '2/5 客户端（正常版，工具链真拷贝 —— junction 搬走会断链）'
& (Join-Path $PSScriptRoot 'pack_client.ps1') -OutDir $clientDir -CopyTools @clientArg

# debug 版**总是重新构建**：前端与壳的产物是按版本编出来的，复用正常版那就是发错包
# （自检里那条"分发版搜不到面板标记"会当场把它拦下）。代价是工具链要拷第二份（约 400 MB）。
Step '2b/5 客户端（debug 版：策略面板 + 退出全屏锁定 + 留痕）'
& (Join-Path $PSScriptRoot 'pack_client.ps1') -OutDir $clientDebugDir -CopyTools -Edition debug

Step '3/5 服务端（管理端壳 + 页面 + 后端单文件）'
& (Join-Path $PSScriptRoot 'pack_admin.ps1') -OutDir $serverDir -NoShortcut @runtimeArg

# 参考解要编译器；工具链真拷贝（junction 指回开发机，搬走就断链）
Step '4/5 试卷编辑器（壳 + 页面 + 参考解 worker + MinGW）'
$editorArgs = @{}
if ($SkipBuild) { $editorArgs['SkipBuild'] = $true }
& (Join-Path $PSScriptRoot 'pack_editor.ps1') -OutDir $editorDir @editorArgs

# 判题器：MinGW + Python + runner-host，全部真拷贝；沙箱在包里才能起来
Step '5/5 判题器（壳 + 页面 + 两个 worker + MinGW + Python + runner-host）'
$graderArgs = @{}
if ($SkipBuild) { $graderArgs['SkipBuild'] = $true }
& (Join-Path $PSScriptRoot 'pack_grader.ps1') -OutDir $graderDir @graderArgs

# ── 2. 样卷与名单 ──────────────────────────────────────
if (-not $SkipSamples) {
  Step '6/6 样卷与名单（让人拿到包就能跑通一场考试）'
  New-Item -ItemType Directory -Force -Path $samplesDir | Out-Null
  $samples = @(
    'sample-cpp-paper.json',
    'sample-python-paper.json',
    'sample-multi-paper.json',
    'sample-always-open-paper.json',
    'roster-sample.csv',
    'roster-sample.xlsx'
  )
  foreach ($name in $samples) {
    $src = Join-Path $repo "test_data\$name"
    if (-not (Test-Path -LiteralPath $src)) { throw "缺少样品：$src" }
    Copy-Item -LiteralPath $src -Destination (Join-Path $samplesDir $name) -Force
  }
  Note ("拷了 $($samples.Count) 个文件到 samples\")
}

# ── 3. 包根：入口与说明 ─────────────────────────────────
Step '写包根入口与说明'
$enc = New-Object System.Text.UTF8Encoding($false)
$encBom = New-Object System.Text.UTF8Encoding($true)

# .cmd：无 BOM ＋ 全 ASCII ＋ CRLF（cmd 按 GBK 双字节读，中文会吞掉下一个字节）
$launcher = @'
@echo off
rem HUST exam system - dev bundle: start the console (double-click friendly).
setlocal
if not exist "%~dp0console\start-console.cmd" goto :missing
call "%~dp0console\start-console.cmd"
exit /b 0

:missing
echo.
echo   [X] console\start-console.cmd is missing.
echo       The bundle was not packed completely - re-run scripts\pack_dev_bundle.ps1
echo.
pause
exit /b 1
'@
$launcherPath = Join-Path $OutDir '启动控制台.cmd'
[IO.File]::WriteAllText($launcherPath, $launcher.Replace("`r`n", "`n").Replace("`n", "`r`n"), $enc)

$readme = @'
HUST C 语言上机考试系统 · 开发测试版（大包）
====================================================================

这个文件夹**解压到哪都能跑**：不需要装 Node，不需要本仓库，也没有快捷方式。
下面说的路径都是相对这个文件夹的。

怎么跑一场考试
----------------
 1. 双击 启动控制台.cmd                 打开控制台（http://127.0.0.1:5740）
 2. 控制台里点「服务端（管理端窗口）」      会弹出管理端窗口
 3. 管理端：选卷 + 选名单（样品在 samples\）、填场次、选一个**空的文件夹**当批次包导出目录，
    然后点「发布」
 4. 回控制台点「客户端（桌面）」→ 登录（账号密码见名单）→ 答题 → 交卷
 5. 管理端：监考页看状态，收卷页「开始收卷」；收卷完成会自动打一次批次包

数据落在哪
----------------
 服务端    server\data\        场次、试卷、名单、提交、批次包记录
 客户端    %LOCALAPPDATA%\hust-exam\
 控制台    %LOCALAPPDATA%\hust-exam-console\   （日志）
 管理端    server\data\、server\profile\
 编辑器    editor\data\        上次打开/导出目录、窗口位置、参考解临时工作区
 判题器    grader\data\        判题记录、来源文件、临时工作区
 **拷走整个文件夹 = 带走数据。**

试卷编辑器
----------------
 控制台点「试卷编辑器」；或在资源管理器里双击 editor\start-editor.cmd。
 它只出卷（paper.json + answer.json），不联网；老师的草稿与产物在对话框里自己选目录。
 参考解生成期望输出用的是包里自带的 MinGW（editor\resources\tools），不需要另装编译器。

判题器
----------------
 控制台点「判题器」；或在资源管理器里双击 grader\start-grader.cmd。
 打开批次包 + 答案（两份文件），复核改分后导出成绩表；数据在 grader\data\。
 它在本机跑学生代码，用包内的 runner-host 做 AppContainer 隔离；沙箱起不来会禁用批改。

两个客户端版本
----------------
 client\        正常版：行为与分发版一致，学生用这个
 client-debug\  debug 版：从左下角的「调试」面板改策略、退出全屏锁定；
                它改过的卷会在交卷包里留痕（debugOverride），别拿它的成绩当真
 两者都占 5731，**不要同时开**（控制台里那张客户端卡是二选一下拉）

这一版没有的东西（别当成坏了）
----------------
 · 补全 / 悬停 / 跳转：要 C/C++ 与 Python 的语言服务（clangd / pyright 已在包内），
 · 首页的「检查更新」按钮

出问题看哪里
----------------
 · 控制台日志  %LOCALAPPDATA%\hust-exam-console\server.log
 · 管理端日志  server\profile\logs\
 · 端口        5730/5731 客户端与引擎、5740 控制台、8080 学生、8081 管理接口（只绑本机）
'@
[IO.File]::WriteAllText((Join-Path $OutDir 'README.txt'), $readme.Replace("`r`n", "`n").Replace("`n", "`r`n"), $encBom)

# ── 3.5 使用数据与 exe 资源 ────────────────────────────
# 包只发程序：场次/提交/判题记录/草稿/profile/日志一律移走（备份在 _cache\bundle-data-backup\），
# 移完还会再扫一遍，发现禁用文件就判打包失败。
Step '清掉使用数据'
& (Join-Path $PSScriptRoot 'clean_bundle_data.ps1') -Bundle $OutDir

# exe 图标与 ProductName / FileVersion（rcedit）。放在自检之前，自检才看得到最终产物。
Step '写 exe 图标与版本资源'
& (Join-Path $PSScriptRoot 'set_exe_meta.ps1') -Bundle $OutDir

# ── 4. 自检（判据写死，不过就报错）──────────────────────
Step '自检'

$fail = New-Object System.Collections.Generic.List[string]

$exes = @(
  @{ Path = (Join-Path $consoleDir 'runtime\HUST-Exam-Console.exe'); What = '控制台壳' },
  @{ Path = (Join-Path $clientDir 'HUST-Exam-Client.exe'); What = '客户端入口' },
  @{ Path = (Join-Path $clientDebugDir 'HUST-Exam-Client-Debug.exe'); What = '客户端 debug 版入口' },
  @{ Path = (Join-Path $serverDir 'runtime\HUST-Exam-Admin.exe'); What = '服务端（管理端）壳' },
  @{ Path = (Join-Path $editorDir 'HUST-Exam-Editor.exe'); What = '试卷编辑器入口' },
  @{ Path = (Join-Path $graderDir 'HUST-Exam-Grader.exe'); What = '判题器入口' }
)
foreach ($item in $exes) {
  if (-not (Test-Path -LiteralPath $item.Path)) { $fail.Add("缺少$($item.What)：$($item.Path)") }
}

$consoleBackend = Join-Path $consoleDir 'app\server\server.mjs'
if (-not (Test-Path -LiteralPath $consoleBackend)) { $fail.Add("控制台后端没打进去：$consoleBackend") }
if (-not (Test-Path -LiteralPath (Join-Path $consoleDir 'app\server\page\index.html'))) {
  $fail.Add('控制台页面没打进去：console\app\server\page\index.html')
}
if (-not (Test-Path -LiteralPath (Join-Path $serverDir 'app\server\server.mjs'))) {
  $fail.Add('管理端里没带服务端单文件：server\app\server\server.mjs')
}

# 包态清单：必须在（否则包态会去读开发用的 processes.json，里头全是 pnpm）
$manifestPath = Join-Path $consoleDir 'app\server\processes.bundle.json'
if (-not (Test-Path -LiteralPath $manifestPath)) {
  $fail.Add('包态进程清单没进包：console\app\server\processes.bundle.json')
}

# 工具链必须是真字节：junction 指回开发机，拷到别人机器就是断链
$gcc = Join-Path $clientDir 'resources\tools\mingw\bin\gcc.exe'
if (-not (Test-Path -LiteralPath $gcc)) {
  $fail.Add("客户端包里没有编译器：$gcc（要 -CopyTools）")
} else {
  $link = (Get-Item -LiteralPath (Join-Path $clientDir 'resources\tools\mingw')).Attributes
  if ($link -band [IO.FileAttributes]::ReparsePoint) {
    $fail.Add('客户端包的 tools\mingw 是目录联接（junction），搬走就断链：要 -CopyTools')
  }
}

# 试卷编辑器：参考解要编译器、要语言包与 prelude（运行期按磁盘读），并且工具链不能是 junction
$editorGcc = Join-Path $editorDir 'resources\tools\mingw\bin\gcc.exe'
if (-not (Test-Path -LiteralPath $editorGcc)) {
  $fail.Add("编辑器包里没有编译器：$editorGcc")
} else {
  $attrs = (Get-Item -LiteralPath (Join-Path $editorDir 'resources\tools\mingw')).Attributes
  if ($attrs -band [IO.FileAttributes]::ReparsePoint) {
    $fail.Add('编辑器包的 tools\mingw 是目录联接（junction），搬走就断链')
  }
}
foreach ($extra in @('languages\c.json', 'runtime\stdio-unbuffered.h')) {
  $path = Join-Path $editorDir "resources\runner-core\$extra"
  if (-not (Test-Path -LiteralPath $path)) { $fail.Add("编辑器包缺 runner-core 资源：$path") }
}
foreach ($extra in @('resources\app\main.cjs', 'resources\app\reference-worker.mjs', 'resources\app\ui\index.html', 'start-editor.cmd')) {
  $path = Join-Path $editorDir $extra
  if (-not (Test-Path -LiteralPath $path)) { $fail.Add("编辑器包缺文件：$path") }
}

# 判题器：两个 worker / 页面 / runner-host / MinGW + Python / runner-core，工具链不能是 junction
$graderGcc = Join-Path $graderDir 'resources\tools\mingw\bin\gcc.exe'
if (-not (Test-Path -LiteralPath $graderGcc)) {
  $fail.Add("判题器包里没有编译器：$graderGcc")
} else {
  $attrs = (Get-Item -LiteralPath (Join-Path $graderDir 'resources\tools\mingw')).Attributes
  if ($attrs -band [IO.FileAttributes]::ReparsePoint) {
    $fail.Add('判题器包的 tools\mingw 是目录联接（junction），搬走就断链')
  }
}
foreach ($extra in @(
    'resources\app\main.cjs',
    'resources\app\preload.cjs',
    'resources\app\grade-worker.mjs',
    'resources\app\rerun-worker.mjs',
    'resources\app\ui\index.html',
    'resources\runner-host.exe',
    'resources\runner-core\languages\python.json',
    'resources\tools\python\python.exe',
    'start-grader.cmd'
  )) {
  $path = Join-Path $graderDir $extra
  if (-not (Test-Path -LiteralPath $path)) { $fail.Add("判题器包缺文件：$path") }
}

# 零本机路径：文本产物里不许出现盘符
$textArtifacts = @(
  (Join-Path $consoleDir 'app\config.json'),
  $manifestPath,
  (Join-Path $consoleDir 'start-console.cmd'),
  (Join-Path $serverDir 'start-admin.cmd'),
  (Join-Path $serverDir 'app\server\server.mjs'),
  (Join-Path $editorDir 'start-editor.cmd'),
  (Join-Path $editorDir 'resources\app\package.json'),
  (Join-Path $graderDir 'start-grader.cmd'),
  (Join-Path $graderDir 'resources\app\package.json'),
  (Join-Path $OutDir '启动控制台.cmd')
)
foreach ($file in $textArtifacts) {
  if (-not (Test-Path -LiteralPath $file)) { $fail.Add("自检要看这个文件，但它不在：$file"); continue }
  $text = [IO.File]::ReadAllText($file)
  if ($text -match '[A-Za-z]:\\') { $fail.Add("文本产物里有盘符：$file") }
  if ($text.IndexOf($repo, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
    $fail.Add("文本产物里有仓库路径：$file")
  }
}

if (-not $SkipSamples) {
  foreach ($name in @('sample-cpp-paper.json', 'roster-sample.csv')) {
    if (-not (Test-Path -LiteralPath (Join-Path $samplesDir $name))) { $fail.Add("samples 里缺 $name") }
  }
}

# 再扫一遍我们自己的程序文件（含 esbuild 产物）：不许出现开发机的路径根。
# 这里**不用** `[A-Za-z]:\` 这种松判据 —— 压缩后的 JS 里 `\s*\d` 之类会误报，
# 只认"这台机器上真实存在的几个根"，误报率是零。
$devRoots = @($repo, $workspace, 'C:\Users\')
$scanDirs = @(
  (Join-Path $consoleDir 'app'),
  (Join-Path $clientDir 'resources\app'),
  (Join-Path $clientDebugDir 'resources\app'),
  (Join-Path $serverDir 'app'),
  (Join-Path $graderDir 'resources\app')
)
foreach ($dir in $scanDirs) {
  if (-not (Test-Path -LiteralPath $dir)) { continue }
  $files = Get-ChildItem -LiteralPath $dir -Recurse -File -Include '*.json', '*.mjs', '*.cjs', '*.cmd', '*.ts', '*.txt', '*.js' -ErrorAction SilentlyContinue
  foreach ($file in $files) {
    $text = [IO.File]::ReadAllText($file.FullName)
    foreach ($root in $devRoots) {
      if ($text.IndexOf($root, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
        $fail.Add("程序文件里有开发机路径（$root）：$($file.FullName)")
        break
      }
    }
  }
}

if ($fail.Count -gt 0) {
  Write-Host "`n[bundle] 自检没过：" -ForegroundColor Red
  foreach ($line in $fail) { Write-Host "  · $line" -ForegroundColor Red }
  throw "大包自检失败（$($fail.Count) 项）"
}

# ── 5. 收尾 ────────────────────────────────────────────
$total = 0
foreach ($dir in @('console', 'client', 'client-debug', 'server', 'editor', 'grader', 'samples')) {
  $full = Join-Path $OutDir $dir
  if (-not (Test-Path -LiteralPath $full)) { continue }
  $sum = (Get-ChildItem -LiteralPath $full -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
  if ($null -eq $sum) { $sum = 0 }
  $total += $sum
  $mb = [math]::Round($sum / 1MB, 1)
  Write-Host ("  {0,-10} {1,8} MB" -f $dir, $mb)
}
Write-Host ("  {0,-10} {1,8} MB" -f '合计', [math]::Round($total / 1MB, 1))

Write-Host "`n[bundle] 完成：$OutDir" -ForegroundColor Green
Write-Host '[bundle] 双击 启动控制台.cmd 开始；搬到别的机器只认这个文件夹。' -ForegroundColor Green
