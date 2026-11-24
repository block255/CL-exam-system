# 编译 runner-host.exe（容器宿主，被引擎与判题器共用）。
#
#   powershell -ExecutionPolicy Bypass -File runner-host\build.ps1
#
# 产物默认落在 _cache\runner-host\runner-host.exe，由 pack_client.ps1 拷进包里。
#
# 为什么用 C# 而不是 C：C 版在这台机器上始终拿不到可用的 container（CreateProcess
# 报 87 / 5），同样的 P/Invoke 顺序在 .NET 里一次就通。Windows 10/11 自带 .NET
# Framework 4.8，不需要额外运行时。来龙去脉见 notes/dev_log/2026-11-19.md §13。
#
# ⚠️ 产物必须从**工作区之外**运行：工作区里的文件带 AppContainer capability 标记，
#    从它启动的进程已经在半个容器里，再建容器进程会被拒（ACCESS_DENIED）。
#    所以验证时要先 `Copy-Item` 到 D:\Hust-CL-Exam-System\run\ 之类的目录再跑。
#
# 本文件是 .ps1，必须以 UTF-8 BOM 保存（PowerShell 5.1 靠 BOM 才按 UTF-8 读中文）。

param(
  [string]$OutDir = ''
)

$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
if ($OutDir -eq '') { $OutDir = Join-Path $repo '_cache\runner-host' }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc)) {
  throw "找不到 C# 编译器：$csc`n（Windows 自带 .NET Framework 4.8；精简版系统可能被移除）"
}

$src = Join-Path $PSScriptRoot 'runner-host.cs'
$exe = Join-Path $OutDir 'runner-host.exe'
if (Test-Path -LiteralPath $exe) { Remove-Item -LiteralPath $exe -Force }

# /codepage:65001 —— 源码是 UTF-8，csc 默认按系统 ANSI 读，中文注释会乱码
& $csc /nologo /target:exe /platform:x64 /optimize+ /codepage:65001 /out:$exe $src
if ($LASTEXITCODE -ne 0) { throw "编译失败（csc 退出码 $LASTEXITCODE）" }
if (-not (Test-Path -LiteralPath $exe)) { throw "编译没有产出：$exe" }

$size = [math]::Round((Get-Item -LiteralPath $exe).Length / 1KB, 1)
Write-Host "[runner-host] $exe（$size KB）" -ForegroundColor Cyan
Write-Host '  验证时先拷到工作区外再跑（见文件头的说明）' -ForegroundColor Yellow
