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

param([switch]$Force)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')

$repo = Split-Path -Parent $PSScriptRoot
$refs = Join-Path $repo 'references'
$tools = Join-Path $repo 'tools'

function Expand-Tool {
  param(
    [Parameter(Mandatory)][string]$Name,
    [Parameter(Mandatory)][string]$Archive,
    [Parameter(Mandatory)][string]$Dest,
    [Parameter(Mandatory)][scriptblock]$Verify
  )

  if (-not (Test-Path -LiteralPath $Archive)) {
    throw "[$Name] 找不到压缩包：$Archive`n（references\ 是手工下载物，不入库；换机器需重新下载）"
  }

  if ((Test-Path -LiteralPath $Dest) -and -not $Force) {
    Write-Host "[$Name] 已存在，跳过（要重解压加 -Force）：$Dest"
    return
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
  & tar.exe -xf $Archive -C $Dest --strip-components=1
  if ($LASTEXITCODE -ne 0) { throw "[$Name] 解压失败（tar 退出码 $LASTEXITCODE）" }

  & $Verify $Dest
  Write-Host "[$Name] OK -> $Dest"
}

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
  -Dest (Join-Path $tools 'mingw') `
  -Verify {
    param($d)
    $gcc = Join-Path $d 'bin\gcc.exe'
    if (-not (Test-Path -LiteralPath $gcc)) { throw 'mingw\bin\gcc.exe 不存在，解压结构可能变了' }
    $version = (& $gcc --version 2>&1 | Select-Object -First 1)
    Write-Host "        版本：$version"
  }

Write-Host ''
Write-Host '工具就绪。electron 不在此列：它由 pnpm install 通过 .npmrc 里的 electron_mirror 下载。'
