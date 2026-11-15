# 造一个开发用考试场次：试卷 + 名单 + server.json，开考时刻从现在算起。
#
# 为什么需要它：样卷是"2020~2099 随时可进"，登录后直接进考试页，看不到待考页。
# 要看"待考 → 到点自动开考"这一段，必须有一个 startAt 在未来的场次。
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File scripts\make_test_exam.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\make_test_exam.ps1 -StartInMinutes 1 -Students 5
#   powershell -ExecutionPolicy Bypass -File scripts\make_test_exam.ps1 -OutDir _cache\my-exam -KeepSubmissions
#
# 默认写到 _cache\server-test（控制台「考试服务」那张卡读的就是它的 server.json）。
# 改完必须**重启那张卡**：配置与试卷都是服务端启动时读进内存的。
param(
  [string]$OutDir = '',
  [int]$StartInMinutes = 2,
  [int]$DurationMin = 20,
  [string]$ExamId = 'dev-exam',
  [int]$Port = 8080,
  [int]$Students = 3,
  [string]$Password = '123456',
  # 开考前多少分钟就允许拉卷；0 = 卡到开考那一刻（这样一定能看到待考页）
  [int]$OpenBeforeMin = 0,
  # 交卷错峰窗口（秒）；开发场次默认关掉，方便对时间
  [int]$AutosubmitJitterSec = 0,
  [switch]$KeepSubmissions,
  [switch]$CleanBatches,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$enc = New-Object System.Text.UTF8Encoding($false)

if ([string]::IsNullOrWhiteSpace($OutDir)) { $OutDir = Join-Path $repo '_cache\server-test' }
if (-not [IO.Path]::IsPathRooted($OutDir)) { $OutDir = Join-Path $repo $OutDir }
$OutDir = [IO.Path]::GetFullPath($OutDir)

# 安全阀：默认只肯清 `_cache\` 下的目录，别把真数据当成测试场次
$cacheRoot = [IO.Path]::GetFullPath((Join-Path $repo '_cache'))
$insideCache = $OutDir.StartsWith($cacheRoot, [StringComparison]::OrdinalIgnoreCase)
if (-not $KeepSubmissions -and -not $insideCache -and -not $Force) {
  throw ("拒绝清理 $OutDir —— 它不在 _cache\ 下。" + "确定是测试目录就加 -Force；不想清就加 -KeepSubmissions。")
}

$template = Join-Path $repo 'test_data\sample-always-open-paper.json'
if (-not (Test-Path $template)) { throw "找不到样卷模板：$template" }

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

# ── 1) 试卷 ────────────────────────────────────────────
$paper = ConvertFrom-Json ([IO.File]::ReadAllText($template, [Text.Encoding]::UTF8))
$start = (Get-Date).AddMinutes($StartInMinutes)
$end = $start.AddMinutes($DurationMin)
$paper.examId = $ExamId
$paper.title = '开发场次 · {0} 开考 · {1} 分钟' -f $start.ToString('HH:mm'), $DurationMin
$paper.startAt = $start.ToString('yyyy-MM-ddTHH:mm:sszzz')
$paper.endAt = $end.ToString('yyyy-MM-ddTHH:mm:sszzz')
$paperPath = Join-Path $OutDir ('{0}-paper.json' -f $ExamId)
[IO.File]::WriteAllText($paperPath, ($paper | ConvertTo-Json -Depth 20), $enc)

# ── 2) 名单 ────────────────────────────────────────────
$surnames = '甲乙丙丁戊己庚辛壬癸'
$list = @()
for ($i = 1; $i -le $Students; $i++) {
  $suffix = if ($i -le $surnames.Length) { $surnames[$i - 1] } else { [string]$i }
  $list += [pscustomobject]@{
    studentId = 'DEV{0:D4}' -f $i
    name      = '学生{0}' -f $suffix
    password  = $Password
  }
}
$rosterPath = Join-Path $OutDir 'students.json'
[IO.File]::WriteAllText($rosterPath, ([pscustomobject]@{ students = $list } | ConvertTo-Json -Depth 5), $enc)

# ── 3) server.json ─────────────────────────────────────
$config = [pscustomobject]@{
  port                 = $Port
  host                 = '127.0.0.1'
  dataRoot             = $OutDir
  examId               = $ExamId
  autosubmitJitterSec  = $AutosubmitJitterSec
  openBeforeMin        = $OpenBeforeMin
}
$configPath = Join-Path $OutDir 'server.json'
[IO.File]::WriteAllText($configPath, ($config | ConvertTo-Json -Depth 5), $enc)

# ── 4) 清场 ────────────────────────────────────────────
# 学号换成了 DEV0001…，旧提交本来也不冲突；清掉只是为了让"批次包"里不含别场的卷。
$removed = @()
if (-not $KeepSubmissions) {
  $subs = Join-Path $OutDir 'submissions'
  if (Test-Path $subs) {
    $count = (Get-ChildItem $subs -Recurse -File | Measure-Object).Count
    Remove-Item $subs -Recurse -Force
    $removed += ('submissions\（{0} 个文件）' -f $count)
  }
  $tokens = Join-Path $OutDir 'tokens.json'
  if (Test-Path $tokens) {
    Remove-Item $tokens -Force
    $removed += 'tokens.json'
  }
}
if ($CleanBatches) {
  $batches = Join-Path $OutDir 'batches'
  if (Test-Path $batches) {
    $count = (Get-ChildItem $batches -Recurse -File | Measure-Object).Count
    Remove-Item $batches -Recurse -Force
    $removed += ('batches\（{0} 个文件）' -f $count)
  }
}

# ── 5) 汇报 ────────────────────────────────────────────
$toStart = [int][Math]::Round(($start - (Get-Date)).TotalSeconds)
$mm = [int][Math]::Floor($toStart / 60)
$ss = [int]($toStart % 60)
Write-Host ''
Write-Host ('场次   {0}' -f $ExamId)
Write-Host ('卷名   {0}' -f $paper.title)
Write-Host ('开考   {0}（{1:D2}:{2:D2} 后）' -f $start.ToString('yyyy-MM-dd HH:mm:ss'), $mm, $ss)
Write-Host ('结束   {0}' -f $end.ToString('HH:mm:ss'))
Write-Host ('名单   {0} 人  {1} … {2}  密码 {3}' -f $Students, $list[0].studentId, $list[$Students - 1].studentId, $Password)
Write-Host ('数据   {0}' -f $OutDir)
if ($removed.Count -gt 0) { Write-Host ('已清   {0}' -f ($removed -join '、')) }
Write-Host ''
Write-Host '下一步'
Write-Host ('  1) 控制台里重启「考试服务」这张卡（进程里还是旧配置与旧卷）')
Write-Host ('  2) 浏览器打开 http://localhost:5730/?source=http')
Write-Host ('  3) 用 {0} / {1} 登录 → 待考页 → 到点自动进考试' -f $list[0].studentId, $Password)
Write-Host ''
