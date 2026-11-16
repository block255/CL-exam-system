# ⚠️ 本文件必须以 UTF-8 BOM 保存
#
# 从本机完整 winlibs 工具链里裁一份"考试客户端专用"的 MinGW（C + C++），
# 产出到 references\MinGW\mingw64\（可选再打 zip）。
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File scripts\pack_mingw.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\pack_mingw.ps1 -Zip -Force
#
# 裁剪口径（只留"编译 + 链接 + 跑"需要的）：
#   bin\                gcc / g++ / c++ / cpp / as / ld / ar / nm / objdump / strip / size / objcopy
#   libexec\...\X\      cc1 / cc1plus / collect2（+ 该目录自带的 DLL）
#   lib\gcc\...\X\      libgcc / crt / 内部头（去掉 plugin）
#   lib\*.a             只留 libgcc / libssp / libatomic（去掉 python / gfortran / bfd / opcodes）
#   include\            C++ 标准库头（这份 winlibs 把它放在顶层 include\）
#   x86_64-w64-mingw32\ 系统头 + 导入库 + 运行库
# 丢掉的：share\（文档）、gdb / cmake / doxygen / cppcheck / gfortran / python3.9 等附加件。
#
# 依赖 DLL 用 objdump 静态分析，而不是"猜"或"全拷"。

param(
  # 开发机上这套 MinGW 的位置；换机器用 -Source 指定
  [string]$Source = 'D:\C_compiler\MinGW-w64\mingw64',
  [string]$Dest,
  [switch]$Zip,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')

$repo = Split-Path -Parent $PSScriptRoot
if (-not $Dest) { $Dest = Join-Path $repo 'references\MinGW\mingw64' }

function Assert-Path([string]$p, [string]$what) {
  if (-not (Test-Path -LiteralPath $p)) { throw "$what 不存在：$p" }
}

Assert-Path $Source 'MinGW 源目录'
$gcc = Join-Path $Source 'bin\gcc.exe'
Assert-Path $gcc 'gcc.exe'

$version = (& $gcc -dumpversion).Trim()
$machine = 'x86_64-w64-mingw32'
$libexecGcc = Join-Path $Source "libexec\gcc\$machine\$version"
Assert-Path $libexecGcc "libexec\gcc\$machine\$version"

if ((Test-Path -LiteralPath $Dest) -and -not $Force) {
  throw "目标已存在：$Dest`n要重做请加 -Force"
}
if (Test-Path -LiteralPath $Dest) { Remove-Item -LiteralPath $Dest -Recurse -Force }
New-Item -ItemType Directory -Force -Path $Dest | Out-Null

function Copy-Into {
  param([string]$From, [string]$ToRel)
  $to = Join-Path $Dest $ToRel
  $toDir = Split-Path -Parent $to
  if (-not (Test-Path $toDir)) { New-Item -ItemType Directory -Force -Path $toDir | Out-Null }
  Copy-Item -LiteralPath $From -Destination $to -Force
}

function Copy-Tree {
  param([string]$FromRel, [string]$ToRel, [string[]]$ExcludeDir = @())
  $src = Join-Path $Source $FromRel
  Assert-Path $src $FromRel
  $dst = Join-Path $Dest $ToRel
  New-Item -ItemType Directory -Force -Path $dst | Out-Null
  $excl = ($ExcludeDir | ForEach-Object { [regex]::Escape($_) }) -join '|'
  Get-ChildItem -LiteralPath $src -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($src.Length).TrimStart('\')
    if ($excl -and $rel -match "(^|\\)($excl)(\\|$)") { return }
    $target = Join-Path $dst $rel
    $td = Split-Path -Parent $target
    if (-not (Test-Path $td)) { New-Item -ItemType Directory -Force -Path $td | Out-Null }
    Copy-Item -LiteralPath $_.FullName -Destination $target -Force
  }
}

Write-Host "[pack] 源：$Source（gcc $version）"
Write-Host "[pack] 目标：$Dest"

# ── 1. bin：只留驱动与常用 binutils ─────────────────────────
$binKeep = @(
  'gcc.exe', 'g++.exe', 'c++.exe', 'cpp.exe',
  'as.exe', 'ld.exe', 'ld.bfd.exe',
  'ar.exe', 'nm.exe', 'objcopy.exe', 'objdump.exe', 'strip.exe', 'size.exe', 'ranlib.exe'
)
$copiedExes = @()
foreach ($name in $binKeep) {
  $p = Join-Path $Source "bin\$name"
  if (Test-Path -LiteralPath $p) {
    Copy-Into $p "bin\$name"
    $copiedExes += (Join-Path $Dest "bin\$name")
  }
}
Write-Host "[pack] bin：$($copiedExes.Count) 个可执行文件"

# ── 2. libexec：cc1 / cc1plus / collect2（+ 目录内 DLL）────
$libexecKeep = @('cc1.exe', 'cc1plus.exe', 'collect2.exe')
foreach ($name in $libexecKeep) {
  $p = Join-Path $libexecGcc $name
  if (Test-Path -LiteralPath $p) {
    Copy-Into $p "libexec\gcc\$machine\$version\$name"
    $copiedExes += (Join-Path $Dest "libexec\gcc\$machine\$version\$name")
  }
}
Get-ChildItem -LiteralPath $libexecGcc -Filter '*.dll' | ForEach-Object {
  Copy-Into $_.FullName "libexec\gcc\$machine\$version\$($_.Name)"
}

# ── 3. 用 objdump 解析这些 exe 到底依赖哪些非系统 DLL ──────
$objdump = Join-Path $Source 'bin\objdump.exe'
$systemDll = '^(KERNEL32|USER32|ADVAPI32|SHELL32|OLE32|OLEAUT32|WS2_32|GDI32|COMDLG32|MSVCRT|api-ms-win-|ext-ms-|NTDLL|CRYPT32|SHLWAPI|VERSION|IMM32|WINMM|DBGHELP|POWRPROF|bcrypt|ucrtbase)'
$neededDlls = @{}
foreach ($exe in $copiedExes) {
  & $objdump -p $exe 2>$null | Select-String 'DLL Name:\s*(\S+)' | ForEach-Object {
    $dll = $_.Matches[0].Groups[1].Value
    if ($dll -notmatch $systemDll) { $neededDlls[$dll] = $true }
  }
}
$missing = @()
foreach ($dll in $neededDlls.Keys) {
  $src = Join-Path $Source "bin\$dll"
  if (Test-Path -LiteralPath $src) {
    Copy-Into $src "bin\$dll"
  } elseif (-not (Test-Path (Join-Path $Dest "libexec\gcc\$machine\$version\$dll"))) {
    $missing += $dll
  }
}
Write-Host "[pack] 依赖 DLL：$($neededDlls.Keys.Count) 个（$($neededDlls.Keys -join ', ')）"
if ($missing.Count -gt 0) { Write-Warning "以下 DLL 未找到（可能来自系统或 libexec）：$([string]::Join(', ', $missing))" }

# ── 4. 其余目录 ───────────────────────────────────────────
Copy-Tree -FromRel "lib\gcc\$machine\$version" -ToRel "lib\gcc\$machine\$version" -ExcludeDir @('plugin')

# lib\ 顶层静态库 / 导入库：只留运行时与 C++ 相关的
foreach ($a in @('libgcc_s.a', 'libssp.a', 'libssp_nonshared.a', 'libatomic.a', 'libatomic.dll.a',
                 'libstdc++.dll.a', 'libsupc++.a')) {
  $p = Join-Path $Source "lib\$a"
  if (Test-Path -LiteralPath $p) { Copy-Into $p "lib\$a" }
}

# C/C++ 运行库 DLL：编译产出的 exe 运行时需要它们（引擎跑程序时把 bin\ 加进 PATH）
foreach ($dll in @('libstdc++-6.dll', 'libgcc_s_seh-1.dll', 'libwinpthread-1.dll')) {
  $p = Join-Path $Source "bin\$dll"
  if (Test-Path -LiteralPath $p) { Copy-Into $p "bin\$dll" }
}

# C++ 标准库头（这份 winlibs 在顶层 include\）
Copy-Tree -FromRel 'include' -ToRel 'include'

# 系统头 + 导入库 + 运行库
Copy-Tree -FromRel $machine -ToRel $machine

# ── 5. 产物统计 ───────────────────────────────────────────
$stat = Get-ChildItem -LiteralPath $Dest -Recurse -File | Measure-Object Length -Sum
Write-Host ("[pack] 产物：{0} 个文件，{1} MB" -f $stat.Count, [math]::Round($stat.Sum / 1MB, 1))

# ── 6. 用裁剪后的工具链自检：编译并运行 C / C++ ───────────
$tmp = Join-Path $env:TEMP 'mingw_pack_check'
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
'#include <stdio.h>
int main(void){ printf("c-ok\n"); return 0; }' | Set-Content -Encoding ascii (Join-Path $tmp 'hello.c')
'#include <iostream>
int main(){ std::cout << "cpp-ok" << std::endl; return 0; }' | Set-Content -Encoding ascii (Join-Path $tmp 'hello.cpp')

$tinyGcc = Join-Path $Dest 'bin\gcc.exe'
$tinyGpp = Join-Path $Dest 'bin\g++.exe'

& $tinyGcc (Join-Path $tmp 'hello.c') -o (Join-Path $tmp 'hello.exe') 2>&1 | Out-String -Width 200 | Write-Host
if (-not (Test-Path (Join-Path $tmp 'hello.exe'))) { throw '裁剪后的 gcc 编译 C 失败' }
$cOut = (& (Join-Path $tmp 'hello.exe')).Trim()
Write-Host "[check] C 编译运行：$cOut"
if ($cOut -ne 'c-ok') { throw "C 输出不符：$cOut" }

& $tinyGpp (Join-Path $tmp 'hello.cpp') -o (Join-Path $tmp 'hello_cpp.exe') 2>&1 | Out-String -Width 200 | Write-Host
if (-not (Test-Path (Join-Path $tmp 'hello_cpp.exe'))) { throw '裁剪后的 g++ 编译 C++ 失败' }
$cppOut = (& (Join-Path $tmp 'hello_cpp.exe')).Trim()
Write-Host "[check] C++ 编译运行：$cppOut"
if ($cppOut -ne 'cpp-ok') { throw "C++ 输出不符：$cppOut" }

# ── 7. 可选打 zip ─────────────────────────────────────────
if ($Zip) {
  $zipPath = Join-Path (Split-Path -Parent $Dest) 'mingw-c-cpp-toolchain.zip'
  if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
  Write-Host "[pack] 压缩 -> $zipPath ..."
  & tar.exe -a -cf $zipPath -C $Dest .
  if ($LASTEXITCODE -ne 0) { throw "压缩失败（tar 退出码 $LASTEXITCODE）" }
  Write-Host ("[pack] zip：{0} MB" -f [math]::Round((Get-Item $zipPath).Length / 1MB, 1))
}

Write-Host ''
Write-Host "完成：$Dest"
