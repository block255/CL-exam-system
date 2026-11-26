# ⚠️ 本文件必须以 UTF-8 BOM 保存（PowerShell 5.1 靠 BOM 才能正确读中文）
#
# 把 `dist\<产品>\<版本>\` 里的安装器发到产物仓库（`block255/CL-exam-system-release`），
# 并更新仓库根的四份清单（client.json / admin.json / editor.json / grader.json）。
#
#   powershell -ExecutionPolicy Bypass -File scripts\publish_release.ps1 -Version 0.2.4 -DryRun
#   powershell -ExecutionPolicy Bypass -File scripts\publish_release.ps1 -Version 0.2.4
#   powershell -ExecutionPolicy Bypass -File scripts\publish_release.ps1 -Version 0.2.4 -Products grader,client
#
# 规矩（见 notes\design\发布与更新.md）：
#   - 一个产品一次版本 = 一个 tag（`client-v0.2.4`；服务端对外叫 `server-v0.2.4`），
#     **不用 releases/latest**（四个产品独立发版会被互相顶掉）；
#   - 每个 release 挂两样：安装包 + SHA256SUMS.txt；
#   - 清单里的 url 指向**具体 tag** 的资产；清单不显示 sha 给使用者（后台校验用）；
#   - 抬版本必须在打载荷之前完成（版本唯一来源是各壳 package.json）。
#
# 前置：本机要能连 GitHub（本机 hosts 被 S302 指向 127.0.0.1，**先启动 Steamcommunity_302**）。
# token：`<工作区>\global_credentials\github_token.txt`（classic，repo scope），永不入库。
# 日志：`_cache\release\publish-<时间>.log`。
#
# 产物仓库只在"用户明确说要发"时才跑本脚本（全局《开发守则》§六.7：发布不是每批都做）。

param(
  [Parameter(Mandatory = $true)][string]$Version,
  [ValidateSet('client', 'grader', 'editor', 'server')][string[]]$Products = @('client', 'grader', 'editor', 'server'),
  # 每个产品的更新说明；不给就用默认的一句
  [hashtable]$Notes = @{},
  [string]$Owner = 'block255',
  [string]$Repo = 'CL-exam-system-release',
  [string]$SourceRepo = 'https://github.com/block255/CL_exam_system',
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$repoRoot = Split-Path -Parent $PSScriptRoot
$workspace = Split-Path (Split-Path $repoRoot -Parent) -Parent
$logDir = Join-Path $repoRoot '_cache\release'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmm'
$log = Join-Path $logDir "publish-$stamp.log"
$cfg = Join-Path $logDir "curl-$stamp.cfg"

function Log([string]$text) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $text
  Write-Host $line
  Add-Content -LiteralPath $log -Value $line -Encoding UTF8
}
function Die([string]$text) { Log "失败：$text"; throw $text }

# 产品差异表：Cap 用于文件名与 tag（服务端对外叫 server）
$spec = @{
  client = @{ Cap = 'Client'; Tag = 'client'; Name = '学生客户端' }
  grader = @{ Cap = 'Grader'; Tag = 'grader'; Name = '判题器' }
  editor = @{ Cap = 'Editor'; Tag = 'editor'; Name = '试卷编辑器' }
  server = @{ Cap = 'Server'; Tag = 'server'; Name = '考试服务（管理端）' }
}
$defaultNote = "修复：在从没运行过本程序的机器上，判题沙箱的容器 profile 建不出来，导致编译/批改不可用（根因已修）。详见源码仓库 notes\dev_log\2026-11-25-反馈批.md。"

# ── 前置检查 ──────────────────────────────────────────────
$tokenPath = Join-Path $workspace 'global_credentials\github_token.txt'
if (-not (Test-Path -LiteralPath $tokenPath)) { Die "找不到 token：$tokenPath" }
$token = ([IO.File]::ReadAllText($tokenPath)).Trim()
if ($token -eq '') { Die 'token 是空的' }

$payloads = @()
foreach ($p in $Products) {
  $s = $spec[$p]
  $dir = Join-Path $repoRoot "dist\$p\$Version"
  $exe = Join-Path $dir "CL-Exam-System-$($s.Cap)-Setup-$Version.exe"
  $sums = Join-Path $dir 'SHA256SUMS.txt'
  if (-not (Test-Path -LiteralPath $exe)) { Die "缺少安装器：$exe（先跑 repack_all.ps1）" }
  if (-not (Test-Path -LiteralPath $sums)) { Die "缺少校验单：$sums" }
  $expected = ((Get-Content -LiteralPath $sums -Encoding UTF8 | Select-Object -First 1) -split '\s+')[0]
  $actual = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLower()
  if ($expected.ToLower() -ne $actual) { Die "$($s.Cap) 校验单与实际哈希不一致：$expected vs $actual" }
  $payloads += [pscustomobject]@{
    Product = $p; Cap = $s.Cap; Tag = $s.Tag; DisplayName = $s.Name
    Exe = $exe; Sums = $sums; Sha = $actual
    TagName = "$($s.Tag)-v$Version"
    AssetName = "CL-Exam-System-$($s.Cap)-Setup-$Version.exe"
    Note = if ($Notes.ContainsKey($p)) { $Notes[$p] } else { $defaultNote }
  }
}

Log "版本 $Version；产品：$($payloads.Product -join ', ')；仓库 $Owner/$Repo"
foreach ($x in $payloads) { Log ("  {0,-8} {1,8:N1} MB  sha={2}" -f $x.Cap, ((Get-Item $x.Exe).Length/1MB), $x.Sha.Substring(0,12)) }
if ($DryRun) { Log '-DryRun：只检查，不发任何请求。'; return }

# ── curl 配置（token 不落在命令行上）──────────────────────
$cfgText = @(
  'silent',
  'show-error',
  'fail-with-body',
  'location',
  'max-time = 900',
  'header = "Authorization: token ' + $token + '"',
  'header = "Accept: application/vnd.github+json"',
  'header = "User-Agent: hust-exam-publish"',
  'header = "X-GitHub-Api-Version: 2022-11-28"'
) -join "`r`n"
[IO.File]::WriteAllText($cfg, $cfgText, (New-Object Text.UTF8Encoding($false)))

$api = "https://api.github.com/repos/$Owner/$Repo"
$uploadBase = "https://uploads.github.com/repos/$Owner/$Repo"

function CurlJson([string[]]$extra) {
  $out = & curl.exe -K $cfg @extra 2>&1 | Out-String
  return $out
}

try {
  # ── 连通性 ───────────────────────────────────────────────
  Log '检查 GitHub 连通性…'
  $probe = CurlJson @('-s', '-o', 'NUL', '-w', '%{http_code}', "$api/releases?per_page=1")
  if ($probe.Trim() -ne '200') { Die "连不上 GitHub API（http=$($probe.Trim())）。本机 hosts 指向 127.0.0.1，先启动 Steamcommunity_302。" }
  Log 'GitHub API 可用'

  foreach ($x in $payloads) {
    Log "──── $($x.DisplayName)（$($x.TagName)）────"

    # 1) 找/建 release
    $releaseJson = CurlJson @('-s', "$api/releases/tags/$($x.TagName)")
    $release = $null
    try { $release = $releaseJson | ConvertFrom-Json } catch { $release = $null }
    if ($release -ne $null -and $release.PSObject.Properties.Name -contains 'id') {
      Log "  release 已存在（id=$($release.id)），复用"
    } else {
      $body = @{
        tag_name = $x.TagName
        name = "$($x.DisplayName) $Version"
        body = "$($x.Note)`r`n`r`n安装包 SHA256：``$($x.Sha)``"
        draft = $false
        prerelease = $false
        target_commitish = 'main'
      } | ConvertTo-Json -Depth 4
      $bodyFile = Join-Path $logDir "body-$($x.Tag).json"
      [IO.File]::WriteAllText($bodyFile, $body, (New-Object Text.UTF8Encoding($false)))
      $created = CurlJson @('-s', '-X', 'POST', '-H', 'Content-Type: application/json', '--data-binary', "@$bodyFile", "$api/releases")
      Remove-Item -LiteralPath $bodyFile -Force -ErrorAction SilentlyContinue
      try { $release = $created | ConvertFrom-Json } catch { Die "建 release 失败：$created" }
      if (-not ($release.PSObject.Properties.Name -contains 'id')) { Die "建 release 返回异常：$created" }
      Log "  已建 release id=$($release.id)"
    }

    # 2) 上传两样资产（已存在就跳过）
    $existing = CurlJson @('-s', "$api/releases/$($release.id)/assets")
    $assets = @()
    try { $assets = @($existing | ConvertFrom-Json) } catch { $assets = @() }
    foreach ($pair in @(@{ Path = $x.Exe; Name = $x.AssetName }, @{ Path = $x.Sums; Name = 'SHA256SUMS.txt' })) {
      $have = $assets | Where-Object { $_.name -eq $pair.Name }
      if ($have) { Log "  资产已存在，跳过：$($pair.Name)"; continue }
      Log ("  上传 {0}（{1:N1} MB）…" -f $pair.Name, ((Get-Item $pair.Path).Length/1MB))
      $url = "$uploadBase/releases/$($release.id)/assets?name=$([uri]::EscapeDataString($pair.Name))"
      $res = & curl.exe -K $cfg -s -X POST -H 'Content-Type: application/octet-stream' --data-binary "@$($pair.Path)" $url 2>&1 | Out-String
      try { $up = $res | ConvertFrom-Json } catch { Die "上传 $($pair.Name) 失败：$res" }
      if (-not ($up.PSObject.Properties.Name -contains 'id')) { Die "上传 $($pair.Name) 返回异常：$res" }
      Log "  上传完成（asset id=$($up.id)，state=$($up.state)）"
    }

    # 3) 回读校验：资产 digest 必须等于本地哈希
    $final = CurlJson @('-s', "$api/releases/$($release.id)/assets")
    $fa = @($final | ConvertFrom-Json)
    $exeAsset = $fa | Where-Object { $_.name -eq $x.AssetName }
    if ($null -eq $exeAsset) { Die "回读不到资产：$($x.AssetName)" }
    if ($exeAsset.digest) {
      $want = "sha256:$($x.Sha)"
      if ($exeAsset.digest -ne $want) { Die "GitHub 侧 digest 与本地不一致：$($exeAsset.digest) vs $want" }
      Log "  digest 一致：$($exeAsset.digest.Substring(0,19))…"
    } else {
      Log '  ⚠ GitHub 未返回 digest（旧接口），跳过回读比对'
    }

    # 4) 更新清单（contents API）
    $manifestName = "$($x.Product).json"
    $manifest = [ordered]@{
      product = $x.Product
      version = $Version
      url = "https://github.com/$Owner/$Repo/releases/download/$($x.TagName)/$($x.AssetName)"
      sha256 = $x.Sha
      notes = $x.Note
      publishedAt = (Get-Date -Format 'yyyy-MM-ddTHH:mm:sszzz')
    }
    $manifestJson = ($manifest | ConvertTo-Json -Depth 3) + "`n"
    $manifestBytes = (New-Object Text.UTF8Encoding($false)).GetBytes($manifestJson)
    $contentB64 = [Convert]::ToBase64String($manifestBytes)

    $cur = CurlJson @('-s', "$api/contents/$manifestName")
    $curObj = $null
    try { $curObj = $cur | ConvertFrom-Json } catch { $curObj = $null }
    $putBody = @{
      message = "release: $($x.Product) $Version"
      content = $contentB64
      branch = 'main'
      sha = if ($curObj -ne $null -and $curObj.PSObject.Properties.Name -contains 'sha') { $curObj.sha } else { $null }
    }
    # sha 为空时不带这个字段（新建文件）
    if ($null -eq $putBody.sha) { $putBody.Remove('sha') }
    $putFile = Join-Path $logDir "put-$($x.Tag).json"
    [IO.File]::WriteAllText($putFile, ($putBody | ConvertTo-Json -Depth 4), (New-Object Text.UTF8Encoding($false)))
    $putRes = CurlJson @('-s', '-X', 'PUT', '-H', 'Content-Type: application/json', '--data-binary', "@$putFile", "$api/contents/$manifestName")
    Remove-Item -LiteralPath $putFile -Force -ErrorAction SilentlyContinue
    try { $pr = $putRes | ConvertFrom-Json } catch { Die "更新清单失败：$putRes" }
    if (-not ($pr.PSObject.Properties.Name -contains 'commit')) { Die "更新清单返回异常：$putRes" }
    Log "  清单已更新：$manifestName（commit $($pr.commit.sha.Substring(0,8))）"
  }

  Log '全部完成。'
  Log "提示：清单走 raw.githubusercontent.com，客户端最长 5 分钟 CDN 缓存；验证用「检查更新」时如仍显示旧版，稍等再点。"
} finally {
  Remove-Item -LiteralPath $cfg -Force -ErrorAction SilentlyContinue
}
