# ⚠️ 本文件必须以 UTF-8 BOM 保存
#
# 把 references\ 里下载好的第三方二进制解压到 tools\（tools 不入库）。
#
#   powershell -ExecutionPolicy Bypass -File scripts\fetch_tools.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\fetch_tools.ps1 -Force
#
# 产物布局（引擎按这个布局找工具，路径写在语言清单里）：
#   tools\clangd\bin\clangd.exe
#   tools\clangd\lib\clang\<版本>\...      （clangd 需要它来解析标准库头文件）
#   tools\pyright\dist\pyright-langserver.js
#   tools\mingw\bin\gcc.exe               （C/C++ 编译器，裁剪版 MinGW）
#   tools\mingw\bin\gdb.exe               （调试器，从 winlibs 完整包里补进来）
#   tools\mingw\share\gdb\                （gdb 的 Python 模块 + **DAP 服务器**）
#   tools\mingw\lib\python3.9\            （gdb 硬链接的 Python 运行时，缺了它一启动就崩）
#   tools\python\python.exe               （Python 运行时，embeddable 包）
#   tools\python\Lib\site-packages\debugpy（Python 调试适配器）

param([switch]$Force)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')

$repo = Split-Path -Parent $PSScriptRoot
$refs = Join-Path $repo 'references'
$tools = Join-Path $repo 'tools'
$mingw = Join-Path $tools 'mingw'

function Expand-Tool {
  param(
    [Parameter(Mandatory)][string]$Name,
    [Parameter(Mandatory)][string]$Archive,
    [Parameter(Mandatory)][string]$Dest,
    [Parameter(Mandatory)][scriptblock]$Verify,
    # 有的包（Python embeddable）根目录直接就是文件，没有顶层目录可剥
    [int]$Strip = 1
  )

  if (-not (Test-Path -LiteralPath $Archive)) {
    throw "[$Name] 找不到压缩包：$Archive`n（references\ 是手工下载物，不入库；换机器需重新下载）"
  }

  if ((Test-Path -LiteralPath $Dest) -and -not $Force) {
    # 只看目录在不在不够：上次解压失败会留下空目录，下次就误判"已就绪"
    $ready = $true
    try { & $Verify $Dest | Out-Null } catch { $ready = $false }
    if ($ready) {
      Write-Host "[$Name] 已就绪，跳过：$Dest"
      return
    }
    Write-Host "[$Name] 目录在但校验不过，重新解压：$Dest"
  }

  if (Test-Path -LiteralPath $Dest) {
    $item = Get-Item -LiteralPath $Dest -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
      # 目录联接（开发期常见）：只删链接本身，绝不动它指向的真实目录
      [IO.Directory]::Delete($Dest)
    } else {
      Remove-Item -LiteralPath $Dest -Recurse -Force
    }
  }
  New-Item -ItemType Directory -Force -Path $Dest | Out-Null

  Write-Host "[$Name] 解压 $([System.IO.Path]::GetFileName($Archive)) ..."
  # bsdtar（Windows 自带）既能解 zip 也能解 tgz；strip-components 去掉顶层目录
  if ($Strip -gt 0) {
    & tar.exe -xf $Archive -C $Dest --strip-components=$Strip
  } else {
    & tar.exe -xf $Archive -C $Dest
  }
  if ($LASTEXITCODE -ne 0) { throw "[$Name] 解压失败（tar 退出码 $LASTEXITCODE）" }

  & $Verify $Dest
  Write-Host "[$Name] OK -> $Dest"
}

# ────────────────────────────────────────────────────────────
# gdb：只从 winlibs 完整包里补「gdb 需要、而裁剪包里没有」的那几样
#
# 为什么不整个包解进 tools\mingw：裁剪包里的 gcc 与 winlibs 包的版本虽然同源，
# 但整包覆盖会把 gcc 那一套 DLL 也换掉 —— 编译器行为不該因为"装了个调试器"而变化。
# 所以只补 gdb.exe、缺的 DLL、share\gdb、lib\python3.9。
# ────────────────────────────────────────────────────────────

# gdb.exe 依赖、而裁剪包不带的那几个（其余 libgmp/libiconv/libmpfr/zlib1/libzstd 已有）
$GDB_DLLS = @(
  'libexpat-1.dll',
  'liblzma-5.dll',
  'libmman.dll',
  'libncursesw6.dll',
  'libsource-highlight-4.dll',
  'xxhash.dll',
  'libpython3.9.dll'
)

function Add-Gdb {
  $zip = Get-ChildItem -LiteralPath (Join-Path $refs 'MinGW') -Filter 'winlibs-*.zip' -File -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if ($null -eq $zip) {
    throw "[gdb] references\MinGW 下没有 winlibs-*.zip。下载地址见 notes\design\客户端\调试.md §10"
  }

  $gdb = Join-Path $mingw 'bin\gdb.exe'
  if ((Test-Path -LiteralPath $gdb) -and -not $Force) {
    Write-Host "[gdb] 已存在，跳过解压：$gdb"
  } else {
    Write-Host "[gdb] 从 $($zip.Name) 取 gdb 与运行时 ..."
    & tar.exe -xf $zip.FullName -C $mingw --strip-components=1 --include 'mingw64/bin/gdb.exe'
    if ($LASTEXITCODE -ne 0) { throw "[gdb] 解 gdb.exe 失败（tar 退出码 $LASTEXITCODE）" }

    foreach ($dll in $GDB_DLLS) {
      if (Test-Path -LiteralPath (Join-Path $mingw "bin\$dll")) { continue }
      & tar.exe -xf $zip.FullName -C $mingw --strip-components=1 --include "mingw64/bin/$dll"
      if ($LASTEXITCODE -ne 0) { throw "[gdb] 解 $dll 失败（tar 退出码 $LASTEXITCODE）" }
    }

    # DAP 服务器就在 share\gdb\python\gdb\dap\ 里，少了它 gdb 只剩 MI
    & tar.exe -xf $zip.FullName -C $mingw --strip-components=1 --include 'mingw64/share/gdb/*'
    if ($LASTEXITCODE -ne 0) { throw "[gdb] 解 share\gdb 失败（tar 退出码 $LASTEXITCODE）" }

    # gdb 硬链接 libpython3.9：没有这套标准库，一启动就 Fatal Python error 退出
    & tar.exe -xf $zip.FullName -C $mingw --strip-components=1 --include 'mingw64/lib/python3.9/*'
    if ($LASTEXITCODE -ne 0) { throw "[gdb] 解 lib\python3.9 失败（tar 退出码 $LASTEXITCODE）" }
  }

  foreach ($need in @('bin\gdb.exe', 'share\gdb\python\gdb\dap', 'lib\python3.9\encodings')) {
    if (-not (Test-Path -LiteralPath (Join-Path $mingw $need))) {
      throw "[gdb] 缺 $need，压缩包结构可能变了"
    }
  }

  # gdb 用内嵌 Python 找标准库：PYTHONHOME 必须指向 mingw 根（它下面有 lib\python3.9）
  $oldPh = $env:PYTHONHOME
  $env:PYTHONHOME = $mingw
    # 不要用 Select-Object -First 1 截断 gdb 的输出：它会提前掐断管道，$LASTEXITCODE 变成 -1
    $raw = & $gdb -nx --data-directory="$(Join-Path $mingw 'share\gdb')" --version 2>&1
    $code = $LASTEXITCODE
    if ($code -ne 0) { throw "[gdb] 起不来（退出码 $code）：$($raw | Select-Object -First 1)" }
    $version = ($raw | Select-Object -First 1)
  if ($LASTEXITCODE -ne 0) { throw "[gdb] 起不来（退出码 $LASTEXITCODE）：$version" }
  Write-Host "        版本：$version"
  $env:PYTHONHOME = $oldPh
}

# gdb 的 DAP 模式里，inferior 会继承 gdb 的 stdin —— 而那就是 DAP 的 JSON 帧管道。
# 不打这个补丁，学生程序一 scanf 就把协议帧吃掉：变量错乱、stopped 事件永远不来。
# 补丁只有 4 行（给 launch 加 stdin 参数，让 run 变成 `run < 文件`）。
function Set-GdbStdinPatch {
  $file = Join-Path $mingw 'share\gdb\python\gdb\dap\launch.py'
  if (-not (Test-Path -LiteralPath $file)) { throw "[gdb 补丁] 找不到 $file（没解 share\gdb？）" }

  $text = [IO.File]::ReadAllText($file)
  if ($text.Contains('stdin: Optional[str] = None')) {
    Write-Host '[gdb 补丁] 已打过，跳过'
    return
  }

  $nl = "`n"
  $a1 = '    env: Optional[Mapping[str, str]] = None,' + $nl + '    stopAtBeginningOfMainSubprogram: bool = False,'
  $b1 = '    env: Optional[Mapping[str, str]] = None,' + $nl + '    stdin: Optional[str] = None,' +
    $nl + '    stopAtBeginningOfMainSubprogram: bool = False,'
  $a2 = '        else:' + $nl + '            cmd = "run"' + $nl + '        exec_and_expect_stop(cmd)'
  $b2 = '        else:' + $nl + '            cmd = "run"' + $nl + '        if stdin is not None:' +
    $nl + '            cmd += " < " + escape_filename(stdin)' + $nl + '        exec_and_expect_stop(cmd)'

  if (-not $text.Contains($a1) -or -not $text.Contains($a2)) {
    throw "[gdb 补丁] launch.py 里找不到锚点（gdb 版本变了？）—— 补丁没打上，调试会吃掉 stdin"
  }

  $text = $text.Replace($a1, $b1).Replace($a2, $b2)
  [IO.File]::WriteAllText($file, $text, (New-Object Text.UTF8Encoding($false)))

  if (-not ([IO.File]::ReadAllText($file)).Contains('stdin: Optional[str] = None')) {
    throw '[gdb 补丁] 写回后校验失败'
  }
  Write-Host '[gdb 补丁] 已加 stdin 重定向（run < 文件）'
}

# ────────────────────────────────────────────────────────────
# Python 运行时 + debugpy
# ────────────────────────────────────────────────────────────

function Add-Debugpy {
  $py = Join-Path $tools 'python'
  $exe = Join-Path $py 'python.exe'
  if (-not (Test-Path -LiteralPath $exe)) { throw "[debugpy] 先解 Python 运行时：$exe" }

  # embeddable 包默认把 site-packages 排除在 sys.path 外，不放开它 import 不到 debugpy
  $pth = Get-ChildItem -LiteralPath $py -Filter 'python*._pth' -File | Select-Object -First 1
  if ($null -eq $pth) { throw '[debugpy] 找不到 python*._pth（embeddable 包的结构变了？）' }
  $lines = @(Get-Content -LiteralPath $pth.FullName -Encoding UTF8)
  if ($lines -notcontains 'Lib\site-packages') {
    $lines += 'Lib\site-packages'
    # ._pth 是纯 ASCII 配置，用无 BOM 写（PowerShell 5.1 的 Set-Content 会加 BOM，别用）
    [IO.File]::WriteAllText($pth.FullName, (($lines -join "`r`n") + "`r`n"), (New-Object Text.ASCIIEncoding))
    Write-Host '[debugpy] _pth 已加入 Lib\site-packages'
  }

  $site = Join-Path $py 'Lib\site-packages'
  New-Item -ItemType Directory -Force -Path $site | Out-Null

  if (Test-Path -LiteralPath (Join-Path $site 'debugpy')) {
    Write-Host '[debugpy] 已解，跳过'
  } else {
    # wheel 就是 zip。优先挑与运行时主版本一致的 cp3xx 轮子，没有就退回通用轮子。
    $ver = $pth.Name -replace '^python(\d+)\._pth$', '$1'
    $wheel = $null
    foreach ($pattern in @("debugpy-*cp$ver*.whl", 'debugpy-*py2.py3-none-any.whl', 'debugpy-*.whl')) {
      $wheel = Get-ChildItem -LiteralPath (Join-Path $refs 'Python_debugpy') -Filter $pattern -File -ErrorAction SilentlyContinue |
        Select-Object -First 1
      if ($null -ne $wheel) { break }
    }
    if ($null -eq $wheel) { throw '[debugpy] references\Python_debugpy 下没有 debugpy-*.whl' }

    Write-Host "[debugpy] 解压 $($wheel.Name) ..."
    & tar.exe -xf $wheel.FullName -C $site
    if ($LASTEXITCODE -ne 0) { throw "[debugpy] 解压失败（tar 退出码 $LASTEXITCODE）" }
  }

  $version = (& $exe -c "import debugpy; print(debugpy.__version__)" 2>&1)
  if ($LASTEXITCODE -ne 0) { throw "[debugpy] 导入失败：$version" }
  Write-Host "        debugpy 版本：$version"
}

# ────────────────────────────────────────────────────────────

Expand-Tool -Name 'clangd' `
  -Archive (Join-Path $refs 'LSP_server\clangd-windows-23.1.0.zip') `
  -Dest (Join-Path $tools 'clangd') `
  -Verify {
    param($d)
    $exe = Join-Path $d 'bin\clangd.exe'
    if (-not (Test-Path -LiteralPath $exe)) { throw "clangd\bin\clangd.exe 不存在，解压结构可能变了" }
    $version = (& $exe --version 2>&1 | Select-Object -First 1)
    Write-Host "        版本：$version"
  }

Expand-Tool -Name 'pyright' `
  -Archive (Join-Path $refs 'LSP_server\pyright.tgz') `
  -Dest (Join-Path $tools 'pyright') `
  -Verify {
    param($d)
    $entry = Join-Path $d 'dist\pyright-langserver.js'
    if (-not (Test-Path -LiteralPath $entry)) { throw "pyright\dist\pyright-langserver.js 不存在，解压结构可能变了" }
  }

Expand-Tool -Name 'mingw' `
  -Archive (Join-Path $refs 'MinGW\mingw-c-cpp-toolchain.zip') `
  -Dest $mingw `
  -Verify {
    param($d)
    $gcc = Join-Path $d 'bin\gcc.exe'
    if (-not (Test-Path -LiteralPath $gcc)) { throw 'mingw\bin\gcc.exe 不存在，解压结构可能变了' }
    $version = (& $gcc --version 2>&1 | Select-Object -First 1)
    Write-Host "        版本：$version"
  }

Add-Gdb
Set-GdbStdinPatch

Expand-Tool -Name 'python' `
  -Archive (Join-Path $refs 'Python_embeddable\python-3.14.10-embed-amd64.zip') `
  -Dest (Join-Path $tools 'python') `
  -Strip 0 `
  -Verify {
    param($d)
    $exe = Join-Path $d 'python.exe'
    if (-not (Test-Path -LiteralPath $exe)) { throw 'python\python.exe 不存在，解压结构可能变了' }
    $version = (& $exe -c "import sys; print(sys.version.split()[0])" 2>&1)
    Write-Host "        版本：$version"
  }

Add-Debugpy

Write-Host ''
Write-Host '工具就绪。electron 不在此列：它由 pnpm install 通过 .npmrc 里的 electron_mirror 下载。'
