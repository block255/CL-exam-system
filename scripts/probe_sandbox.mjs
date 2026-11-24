/**
 * 沙箱并发探针（验 2026-11-24 的"profile 被并发重建 → gcc/用例失败"那个坑）。
 *
 * 它只做两件事之一：
 *   psid    并发起 N 个 `runner-host --print-sid`（derive-only，不创建 profile）
 *   compile 并发起 runner-host + gcc 编译 hello.c（真实走容器的 AC\Temp）
 *
 * 判据（改前红 / 改后绿）：
 *   - 旧版 runner-host：psid 模式下事件日志会出现 ID 21（创建失败）与 ID 39（重建），
 *     compile 模式约 10% 编译失败（`runner-host: CreateProcess failed (GetLastError=2)`
 *     或 `Cannot create temporary file ...\AC\Temp: Permission denied`）。
 *   - 现在：两种模式都应 0 失败，事件日志里**没有** ID 21/32/39（只 derive，不碰 profile）。
 *
 * 用法（仓库根；默认路径是**开发机**的绿色目录，换机器用参数覆盖）：
 *   node scripts/probe_sandbox.mjs --mode psid --rounds 50 --concurrency 4
 *   node scripts/probe_sandbox.mjs --mode compile --rounds 30 --concurrency 4
 *
 * 参数：
 *   --host <path>     runner-host.exe（默认 D:\Hust-CL-Exam-System\run\hust-exam-dev\grader\resources\runner-host.exe）
 *   --gcc  <path>     gcc.exe（默认同上目录 resources\tools\mingw\bin\gcc.exe）
 *   --work <dir>      编译工作区（默认 D:\Hust-CL-Exam-System\tmp\probe-ws；必须在工作区外）
 *   --no-events       不查事件日志
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback
}
const flag = (name) => args.includes(`--${name}`)

const HOST = arg('host', 'D:/Hust-CL-Exam-System/run/hust-exam-dev/grader/resources/runner-host.exe')
const GCC = arg('gcc', 'D:/Hust-CL-Exam-System/run/hust-exam-dev/grader/resources/tools/mingw/bin/gcc.exe')
const WORK = arg('work', 'D:/Hust-CL-Exam-System/tmp/probe-ws')
const MODE = arg('mode', 'compile')
const ROUNDS = Number(arg('rounds', MODE === 'psid' ? 50 : 30))
const CONCURRENCY = Number(arg('concurrency', 4))

if (!existsSync(HOST)) throw new Error(`找不到 runner-host：${HOST}`)
if (MODE !== 'psid' && MODE !== 'compile') throw new Error(`--mode 只认 psid / compile`)

const run = (file, argv, options = {}) =>
  execFileSync(file, argv, { encoding: 'utf8', windowsHide: true, ...options }).trim()

function start(argsList) {
  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn(HOST, argsList, {
      cwd: MODE === 'compile' ? WORK : undefined,
      windowsHide: true,
      env: { ...process.env, TMP: join(WORK, 'tmp'), TEMP: join(WORK, 'tmp') },
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('error', (error) => resolve({ code: -1, ms: Date.now() - started, out, err: String(error) }))
    child.on('close', (code) => resolve({ code, ms: Date.now() - started, out, err }))
  })
}

// 容器要能读 cwd：与 grade.ts 的 ensureWorkspaceGranted 同一件事
function grantWorkspace(sid) {
  run('icacls', [WORK, '/grant', `*${sid}:(OI)(CI)F`, '/T', '/C'])
}

const compile = (round, index) =>
  start(['--exe', GCC, '--cwd', WORK, '--', '-std=c11', '-O0', '-o', `out-${round}-${index}.exe`, 'hello.c'])

const psid = () => start(['--print-sid'])

// 事件日志只统计"改 profile"的三类：21=创建失败，32=删目录失败，39=创建成功
function eventCounts(startIso, endIso) {
  const script = [
    `$s=[datetime]'${startIso}'; $e=[datetime]'${endIso}';`,
    `$ev = Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-AppModel-Runtime/Admin'; StartTime=$s; EndTime=$e} -ErrorAction SilentlyContinue;`,
    `$ev | Where-Object { $_.Id -in 21,32,39 } | Group-Object Id | ForEach-Object { "$($_.Name)=$($_.Count)" }`,
  ].join(' ')
  try {
    const out = run('powershell.exe', ['-NoProfile', '-Command', script])
    return out === '' ? '21=0 32=0 39=0' : out.replace(/\r?\n/g, ' ')
  } catch (error) {
    return `读不到事件日志：${error instanceof Error ? error.message.split('\n')[0] : String(error)}`
  }
}

const pad = (n) => String(n).padStart(2, '0')
const local = (date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`

;(async () => {
  if (MODE === 'compile') {
    if (!existsSync(GCC)) throw new Error(`找不到 gcc：${GCC}`)
    rmSync(WORK, { recursive: true, force: true })
    mkdirSync(join(WORK, 'tmp'), { recursive: true })
    writeFileSync(join(WORK, 'hello.c'), '#include <stdio.h>\nint main(void){ printf("hi\\n"); return 0; }\n', 'utf8')
    grantWorkspace(run(HOST, ['--print-sid', '--create']))
  }

  const startedAt = new Date()
  const results = []
  for (let round = 0; round < ROUNDS; round++) {
    const batch = await Promise.all(
      Array.from({ length: CONCURRENCY }, (_, i) => (MODE === 'psid' ? psid() : compile(round, i))),
    )
    results.push(...batch)
    if ((round + 1) % 10 === 0) process.stdout.write(`.${round + 1}`)
  }
  const endedAt = new Date()

  const fails = results.filter((item) => item.code !== 0 || (MODE === 'psid' && !/^S-1-15-2-/.test(item.out.trim())))
  const summary = {
    mode: MODE,
    rounds: ROUNDS,
    concurrency: CONCURRENCY,
    launches: results.length,
    failures: fails.length,
    avgMs: Math.round(results.reduce((a, b) => a + b.ms, 0) / results.length),
    samples: fails.slice(0, 5).map((item) => ({ code: item.code, ms: item.ms, stderr: item.err.trim().slice(0, 300) })),
    events: flag('no-events') ? '跳过' : eventCounts(local(startedAt), local(endedAt)),
  }
  console.log('\n' + JSON.stringify(summary, null, 2))
  if (fails.length > 0) process.exitCode = 1
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
