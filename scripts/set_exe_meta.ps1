# ⚠️ 本文件必须以 UTF-8 BOM 保存
#
# 给打包出来的 exe 写图标与版本资源（ProductName / FileDescription / CompanyName /
# LegalCopyright / FileVersion）。用的是 rcedit（electron-builder 的 winCodeSign 里带着）。
#
#   powershell -ExecutionPolicy Bypass -File scripts\set_exe_meta.ps1 -Bundle D:\Hust-CL-Exam-System\run\hust-exam-dev
#   powershell -ExecutionPolicy Bypass -File scripts\set_exe_meta.ps1 -Exe <某个 exe> -Product client
#
# 打包脚本在末尾各自调一次（-Exe ... -Product ...），这样每次重打都带上图标。
# 没有签名：改过资源后 exe 依旧未签名，和"不做代码签名"的决定一致。

param(
  [string]$Bundle = '',
  [string]$Exe = '',
  [ValidateSet('client', 'client-debug', 'admin', 'editor', 'grader', 'console')]
  [string]$Product = 'client'
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')

$repo = Split-Path -Parent $PSScriptRoot

# 产品 → 显示名 / 图标 / 版本来源（版本唯一来源是各自壳的 package.json）
# 显示名与安装器的 DISPLAY_NAME 保持一致（学生客户端 / 试卷编辑器 / 判题器 / 服务端）。
$products = @{
  'client'       = @{ Name = '学生客户端';            Icon = 'client.ico';  VersionFile = 'desktop\package.json' }
  'client-debug' = @{ Name = '学生客户端（调试版）';   Icon = 'client.ico';  VersionFile = 'desktop\package.json' }
  'admin'        = @{ Name = '服务端';                Icon = 'admin.ico';   VersionFile = 'admin-shell\package.json' }
  'editor'       = @{ Name = '试卷编辑器';             Icon = 'editor.ico';  VersionFile = 'editor-shell\package.json' }
  'grader'       = @{ Name = '判题器';                Icon = 'grader.ico';  VersionFile = 'grader-shell\package.json' }
  'console'      = @{ Name = '开发控制台';             Icon = 'console.ico'; VersionFile = 'console-shell\package.json' }
}

function Get-Rcedit {
  $rcedit = Join-Path $repo '_cache\tools\winCodeSign\rcedit-x64.exe'
  if (Test-Path -LiteralPath $rcedit) { return $rcedit }

  $tools = Join-Path $repo '_cache\tools'
  New-Item -ItemType Directory -Force -Path $tools | Out-Null
  $archive = Join-Path $tools 'winCodeSign-2.6.0.7z'
  if (-not (Test-Path -LiteralPath $archive)) {
    Write-Host '[meta] 下载 winCodeSign（rcedit 在里面，约 5 MB）' -ForegroundColor Yellow
    Invoke-WebRequest 'https://npmmirror.com/mirrors/electron-builder-binaries/winCodeSign-2.6.0/winCodeSign-2.6.0.7z' `
      -OutFile $archive -UseBasicParsing
  }
  $out = Join-Path $tools 'winCodeSign'
  if (Test-Path -LiteralPath $out) { Remove-Item -LiteralPath $out -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $out | Out-Null
  # Windows 自带的 bsdtar 能读 7z（libarchive），不需要装 7-Zip
  & "$env:SystemRoot\System32\tar.exe" -xf $archive -C $out
  if (-not (Test-Path -LiteralPath $rcedit)) { throw "解压后仍找不到 rcedit：$rcedit" }
  return $rcedit
}

function Set-ExeMeta([string]$path) {
  $info = $products[$Product]
  $version = (Get-Content -LiteralPath (Join-Path $repo $info.VersionFile) -Raw -Encoding UTF8 | ConvertFrom-Json).version
  if ([string]::IsNullOrWhiteSpace($version)) { throw "$($info.VersionFile) 里没有 version" }

  $rcedit = Get-Rcedit
  # rcedit 在**工作区外**提交资源时会报 "Unable to commit changes"（实测：同样的文件搬进
  # 工作区再改就成功）。所以先拷一份到 `_cache\meta\`，改完再拷回去。
  $stage = Join-Path $repo '_cache\meta'
  New-Item -ItemType Directory -Force -Path $stage | Out-Null
  $temp = Join-Path $stage ([IO.Path]::GetFileName($path))
  Copy-Item -LiteralPath $path -Destination $temp -Force

  & $rcedit $temp `
    --set-icon (Join-Path $repo ('assets\icons\' + $info.Icon)) `
    --set-version-string 'ProductName' $info.Name `
    --set-version-string 'FileDescription' $info.Name `
    --set-version-string 'CompanyName' 'HUST' `
    --set-version-string 'LegalCopyright' '© 2026 HUST' `
    --set-file-version $version `
    --set-product-version $version
  if ($LASTEXITCODE -ne 0) { throw "rcedit 失败（$Product）：$path" }

  Copy-Item -LiteralPath $temp -Destination $path -Force
  Remove-Item -LiteralPath $temp -Force
}

if ($Bundle -ne '') {
  $Bundle = [IO.Path]::GetFullPath($Bundle)
  $targets = @(
    @{ Path = 'client\HUST-Exam-Client-App.exe'; Product = 'client' },
    @{ Path = 'client\HUST-Exam-Client.exe'; Product = 'client' },
    @{ Path = 'client-debug\HUST-Exam-Client-Debug-App.exe'; Product = 'client-debug' },
    @{ Path = 'client-debug\HUST-Exam-Client-Debug.exe'; Product = 'client-debug' },
    @{ Path = 'server\runtime\HUST-Exam-Admin.exe'; Product = 'admin' },
    @{ Path = 'console\runtime\HUST-Exam-Console.exe'; Product = 'console' },
    @{ Path = 'editor\HUST-Exam-Editor.exe'; Product = 'editor' },
    @{ Path = 'grader\HUST-Exam-Grader.exe'; Product = 'grader' }
  )
  foreach ($item in $targets) {
    $full = Join-Path $Bundle $item.Path
    if (-not (Test-Path -LiteralPath $full)) { throw "大包里缺这个 exe：$full" }
    $Product = $item.Product
    Set-ExeMeta $full
    $v = (Get-Item -LiteralPath $full).VersionInfo
    Write-Host ("  {0,-42} {1}  {2}" -f $item.Path, $v.ProductName, $v.FileVersion) -ForegroundColor Green
  }
  Write-Host "[meta] 完成：$($targets.Count) 个 exe 已写入图标与版本资源" -ForegroundColor Green
  return
}

if ($Exe -ne '') {
  if (-not (Test-Path -LiteralPath $Exe)) { throw "找不到 exe：$Exe" }
  Set-ExeMeta $Exe
  $v = (Get-Item -LiteralPath $Exe).VersionInfo
  Write-Host ("[meta] {0} → {1} {2}" -f $Exe, $v.ProductName, $v.FileVersion) -ForegroundColor Green
  return
}

throw '要么给 -Bundle，要么给 -Exe（配合 -Product）'
