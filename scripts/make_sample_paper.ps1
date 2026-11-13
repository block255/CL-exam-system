<#
.SYNOPSIS
    用样卷生成一份"时间合适"的试卷，用来验倒计时、自动开考、时间到自动交卷。

.DESCRIPTION
    test_data\sample-always-open-paper.json 是"永远可考"的样卷（2020 → 2099），
    方便随时进考试，但它的剩余时间是六万多个小时，验不了倒计时。

    这个脚本把它复制一份，只改 examId / title / startAt / endAt：
      -StartInSec -30   表示"30 秒前已经开考"
      -DurationMin 2    表示"考试时长 2 分钟"

    产物默认写到 test_data\<examId>-paper.json（这类文件已忽略，因为一会儿就过期）。

.EXAMPLE
    # 已经开考、还剩 2 分钟：用来验倒计时与"时间到自动交卷"
    powershell -ExecutionPolicy Bypass -File scripts\make_sample_paper.ps1 -DurationMin 2

.EXAMPLE
    # 60 秒后才开考：用来验待考页与"自动进入考试"
    powershell -ExecutionPolicy Bypass -File scripts\make_sample_paper.ps1 -StartInSec 60 -DurationMin 5
#>
[CmdletBinding()]
param(
    [string]$ExamId = 'sample-quick',
    # 负数 = 已经开考了多少秒；正数 = 还要等多少秒才开考
    [int]$StartInSec = -30,
    [int]$DurationMin = 2,
    [string]$OutFile = ''
)

$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
$base = Join-Path $repo 'test_data\sample-always-open-paper.json'
if (-not (Test-Path $base)) {
    throw "找不到基础样卷：$base"
}
if ($OutFile -eq '') {
    # 文件名必须等于 <examId>-paper.json：服务端就是按这个名字找卷子的，拷进去不用改名
    $OutFile = Join-Path $repo ('test_data\{0}-paper.json' -f $ExamId)
}

$paper = Get-Content $base -Raw -Encoding UTF8 | ConvertFrom-Json

$start = (Get-Date).AddSeconds($StartInSec)
$end = $start.AddMinutes($DurationMin)
$fmt = 'yyyy-MM-ddTHH:mm:sszzz'

$paper.examId = $ExamId
$paper.title = '快测卷 · {0} 分钟（测试用）' -f $DurationMin
$paper.startAt = $start.ToString($fmt)
$paper.endAt = $end.ToString($fmt)

$json = $paper | ConvertTo-Json -Depth 40

# Windows PowerShell 5.1 的 ConvertTo-Json 会把中文转成 \uXXXX，人读不了。
# 这里还原回来（用负向后顾避开内容里本来就有的反斜杠）。
$json = [regex]::Replace($json, '(?<!\\)\\u([0-9a-fA-F]{4})', {
    param($m)
    [string][char][Convert]::ToInt32($m.Groups[1].Value, 16)
})

[IO.File]::WriteAllText($OutFile, $json, (New-Object Text.UTF8Encoding $false))

Write-Host "已生成：$OutFile"
Write-Host ("  examId   {0}" -f $paper.examId)
Write-Host ("  startAt  {0}" -f $paper.startAt)
Write-Host ("  endAt    {0}" -f $paper.endAt)
if ($StartInSec -gt 0) {
    Write-Host ("  还有 {0} 秒开考（可验待考页）" -f $StartInSec)
}
else {
    Write-Host ("  已开考 {0} 秒，还剩约 {1} 分钟（可验倒计时）" -f (-$StartInSec), $DurationMin)
}
