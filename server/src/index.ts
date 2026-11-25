/**
 * 收卷服务入口。
 *
 * **两个监听器**（`服务端/架构.md` §8.1）：
 *   - `port`（默认 8080，绑 `host`）给**学生**——`/api/*`
 *   - `adminPort`（默认 8081，**只绑 `127.0.0.1`**）给**管理端**——`/admin/*`
 * 学生能连的那个端口上没有任何 `/admin/*` 路径。
 *
 * 启动顺序是死的：**config → run（examId 与时间轴）→ 试卷 → 名单**。
 * `run.json` 不存在时直接拒绝启动——那时还没有场次，服务跑起来也没有意义。
 *
 * 这个进程**一行学生代码都不跑**——判题是另一个程序的事（ADR-010）。
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import {
  mergePolicy,
  type ExamMeta,
  type HeartbeatCommand,
  type HeartbeatPush,
  type HeartbeatResult,
  type SubmitReceipt,
} from '@hust-exam/shared'
import { addToken, bearerOf, issueToken, loadTokens, revokeOthers, saveTokens, verifyToken } from './auth.ts'
import { createAdminServer } from './admin.ts'
import { appendAudit } from './audit.ts'
import { loadConfig, submissionDirOf, type ServerConfig } from './config.ts'
import { tickRun, type Context } from './context.ts'
import { readTextFile } from './file.ts'
import { handlePreflight, readJsonBody, sendErr, sendOk } from './http.ts'
import { loadPaper } from './paper.ts'
import { createGate } from './limits.ts'
import { Presence } from './presence.ts'
import { loadRoster } from './roster.ts'
import { endMsOf, loadRun, startMsOf } from './run.ts'
import { handleSubmit, recoverReceipts } from './submit.ts'
import { SERVER_VERSION } from './version.ts'
import { startDiscovery } from './discovery.ts'
import { join } from 'node:path'
import { hostname } from 'node:os'

const JSON_LIMIT = 256 * 1024
/** 心跳请求体只带两个短字段，别让人拿它当上传通道 */
const HEARTBEAT_LIMIT = 8 * 1024

export async function main(): Promise<void> {  const config = loadConfig()

  // 启动顺序：run.json 里才有 examId 与时间轴（ADR-030）
  const run = await loadRun(config)
  const paper = await loadPaper(config, run.examId, run.paperFile)
  const roster = await loadRoster(config, run.rosterFile)
  const tokens = await loadTokens(config)

  const presence = new Presence()
  const knownReceipts = await presence.fillFromDisk(config, roster)

  const ctx: Context = {
    config,
    run,
    paper,
    roster,
    tokens,
    presence,
    policy: mergePolicy(paper.paper.policy),
    uploads: createGate(config.maxConcurrentUploads, MAX_QUEUED_UPLOADS),
    bootedAt: new Date().toISOString(),
  }

  // 上次在 rename 之后、写回执之前崩掉的，这里补上
  const fixed = await recoverReceipts(config)
  if (fixed > 0) console.log(`[server] 补了 ${fixed} 张回执`)
  printBanner(ctx, knownReceipts)

  // 局域发现（UDP 8082）：客户端不知道 IP，靠它问出"这台在跑哪场考试"。
  // 端口被占不致命——HTTP 才是考试本身，缺了发现客户端还能靠 client.json 连。
  const discovery = startDiscovery(() => ({
    title: ctx.run.title ?? ctx.paper.paper.title,
    status: ctx.run.status,
    examId: ctx.run.examId,
    serverName: hostname(),
    port: ctx.config.port,
    version: SERVER_VERSION,
  }))

  const studentServer = createServer((req, res) => {
    void route(ctx, req, res).catch((err: unknown) => {
      console.error('[server] 未捕获错误：', err)
      if (!res.headersSent) sendErr(res, 500, { code: 'internal', message: (err as Error).message })
    })
  })

  studentServer.listen(config.port, config.host, () => {
    console.log(`[server] 学生入口 http://${config.host}:${config.port}`)
    console.log('[server] 客户端连法：局域网内自动发现；发现不到时读安装目录的 client.json')
  })

  const adminServer = createAdminServer(ctx)
  adminServer.listen(config.adminPort, '127.0.0.1', () => {
    console.log(`[server] 管理入口 http://127.0.0.1:${config.adminPort}（只本机）`)
    if (config.adminToken === '') {
      console.log('[server] 没有管理口令（数据根写不了，也没给 HUST_EXAM_ADMIN_TOKEN）：/admin/* 一律 403')
    }
  })

  const shutdown = (): void => {
    console.log('[server] 收到退出信号，停监听')
    discovery.close()
    studentServer.close()
    adminServer.close()
    // 给在途响应一点时间；不挂起进程
    setTimeout(() => process.exit(0), 100).unref()
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

function printBanner(ctx: Context, knownReceipts: number): void {
  const { config, run, paper, roster } = ctx
  console.log('')
  console.log(`[server] v${SERVER_VERSION}  场次 ${run.examId}  状态 ${run.status}`)
  console.log(`[server] 时间    ${run.startAt} → ${run.endAt}`)
  console.log(`[server] 数据根  ${config.dataRoot}`)
  console.log(`[server] 试卷    ${run.paperFile}  sha256 ${paper.sha256.slice(0, 12)}…  ${paper.questionCount} 题 / 满分 ${paper.maxTotal}`)
  console.log(`[server] 名单    ${run.rosterFile}  ${roster.size} 人${knownReceipts > 0 ? `  已有回执 ${knownReceipts} 份` : ''}`)
  console.log('')
}

/** 排队上限：超过这么多还在等，就直接 429（不把连接继续吊着） */
const MAX_QUEUED_UPLOADS = 256

async function route(ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = req.method ?? 'GET'
  const url = new URL(req.url ?? '/', 'http://localhost')
  const path = url.pathname

  if (method === 'OPTIONS') return handlePreflight(res)

  // 每个请求先推一下时间：到点自动开考/结束（变了才落盘）
  await tickRun(ctx)

  if (method === 'GET' && path === '/api/meta') return meta(ctx, res)
  if (method === 'POST' && path === '/api/login') return login(ctx, req, res)
  if (method === 'GET' && path === '/api/paper') return paperOf(ctx, req, res)
  if (method === 'POST' && path === '/api/submit') return submitWithGate(ctx, req, res)
  if (method === 'POST' && path === '/api/heartbeat') return heartbeat(ctx, req, res)

  return sendErr(res, 404, { code: 'no-such-exam', message: `没有这个接口：${method} ${path}` })
}

/**
 * 收卷入口：过并发闸门（`服务端/架构.md` §5.1）。
 *
 * 同时只处理 `maxConcurrentUploads` 份，其余排队；**队列也满了立刻回 429**，
 * 不把连接吊着 —— 吊着比拒绝更糟（客户端超时 → 学生反复点 → 压力更大）。
 */
async function submitWithGate(ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
  let release: (() => void) | null = null
  try {
    release = await ctx.uploads.acquire()
  } catch {
    res.setHeader('retry-after', '2')
    return sendErr(res, 429, { code: 'too-many', message: '同时交卷的人太多，请稍后自动重试' })
  }

  try {
    // 排队期间客户端可能已经断了：别再白做一遍收卷
    if (res.writableEnded || req.destroyed) return
    await handleSubmit(ctx, req, res)
  } finally {
    release()
  }
}

// ── GET /api/meta ──────────────────────────────────────
//
// 登录前就能拿到，所以**绝对不含题目**。带了题就等于登录前能看卷。
//
// `status: idle` 时**连 `exam` 块都不给**——没有场次就没有卷信息，
// 客户端据此停在首页（`客户端/流程与状态.md` §4.3）。

function meta(ctx: Context, res: ServerResponse): void {
  const { paper, config, policy, run } = ctx
  const body: ExamMeta = {
    serverName: '机房考试服务器',
    protocol: 1,
    status: run.status,
    ...(run.status === 'idle'
      ? {}
      : {
          exam: {
            examId: run.examId,
            // 标题权威在试卷；run.json 里那份是「准备开始考试」抄下来的副本（改卷不影响在考的场次）
            title: run.title ?? paper.paper.title,
            startAt: run.startAt,
            endAt: run.endAt,
            paperSha256: paper.sha256,
            questionCount: paper.questionCount,
            sectionCount: paper.sectionCount,
            policySummary: {
              compile: policy.compile,
              run: policy.run,
              test: policy.test,
              hint: policy.hint,
                        debug: policy.debug,
            },
            autosubmitJitterSec: config.autosubmitJitterSec,
          },
        }),
  }
  sendOk(res, body)
}

// ── POST /api/login ────────────────────────────────────

interface LoginBody {
  studentId?: unknown
  password?: unknown
  machineName?: unknown
}

async function login(ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { roster, tokens, config, presence, run } = ctx

  let body: LoginBody
  try {
    body = await readJsonBody<LoginBody>(req, JSON_LIMIT)
  } catch (err) {
    return sendErr(res, 400, { code: 'bad-request', message: (err as Error).message })
  }

  // 场次状态不对就别让人进（§4.3 那张表）
  if (run.status === 'idle') {
    return sendErr(res, 403, { code: 'not-ready', message: '本场考试尚未安排' })
  }
  if (run.status === 'ended') {
    return sendErr(res, 403, { code: 'exam-ended', message: '本场考试已结束' })
  }

  const studentId = String(body.studentId ?? '').trim()
  const password = String(body.password ?? '')
  if (studentId === '') return sendErr(res, 400, { code: 'bad-request', message: '学号不能为空' })
  if (password === '') return sendErr(res, 400, { code: 'bad-request', message: '密码不能为空' })

  const entry = roster.get(studentId)
  // 不区分"没这个人"和"密码错"：别给学生一个枚举学号的接口
  if (entry === undefined || entry.password !== password) {
    return sendErr(res, 401, { code: 'unauth', message: '学号或密码不对' })
  }

  const now = new Date()
  const token = issueToken()
  addToken(tokens, token, studentId, now)
  // 新登录顶掉该学号的旧会话（§6.6）——旧机器下次心跳会收到 token-revoked/replaced
  const revoked = revokeOthers(tokens, studentId, token, 'replaced', now)
  await saveTokens(config, tokens)

  const machineName = String(body.machineName ?? '').trim().slice(0, 64)
  presence.noteLogin(studentId, machineName === '' ? null : machineName)
  if (revoked > 0) await appendAudit(config, '顶掉旧会话', `${studentId}（${revoked} 个）`)

  const receipt = await readReceipt(config, studentId)
  sendOk(res, {
    token,
    student: { studentId: entry.studentId, name: entry.name },
    alreadySubmitted: receipt !== null,
    ...(receipt !== null ? { receipt } : {}),
  })
}

// ── GET /api/paper ─────────────────────────────────────

async function paperOf(ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { config, run, paper, tokens } = ctx

  const token = bearerOf(req.headers.authorization)
  if (token === null) return sendErr(res, 401, { code: 'unauth', message: '缺少 token' })
  const verified = verifyToken(tokens, token)
  if (!verified.ok) {
    return sendErr(res, 401, {
      code: verified.code,
      message: verified.code === 'token-revoked' ? '会话已被注销，请重新登录' : 'token 无效，请重新登录',
      ...(verified.reason === undefined ? {} : { reason: verified.reason }),
    })
  }

  const now = Date.now()
  const startMs = startMsOf(run)
  const endMs = endMsOf(run)
  const openFrom = startMs - config.openBeforeMin * 60_000

  if (now < openFrom) {
    return sendErr(res, 403, {
      code: 'too-early',
      message: `还没到开放时间（${new Date(openFrom).toLocaleString('zh-CN')} 才可拉卷）`,
    })
  }
  if (now > endMs) {
    return sendErr(res, 403, { code: 'exam-ended', message: '本场考试已结束' })
  }

  const receipt = await readReceipt(config, verified.record.studentId)
  if (receipt !== null) {
    return sendErr(res, 409, { code: 'already-submitted', message: '该学号已交卷', receipt })
  }

  // 卷里**没有**时间轴（ADR-030）：时刻只从 `/api/meta` 与心跳来。
  // 以前这里把 `run` 的两个时刻拼进 paper 再发，等于让同一件事有两个出处——
  // 客户端于是"待考页看场次、考试页看卷"，全靠这一行维持一致。现在不拼了。
  sendOk(res, { paper: paper.paper })
}

// ── POST /api/heartbeat ────────────────────────────────
//
// 客户端在待考期与考试期每 10 秒问一次。
//
// 四件事：校时、收指令、**报位置**（进没进答题页 / 哪台机器）、**拿最新时间轴**。
// 指令来源是数据根下两个文件（管理端写，也能手工投）：
//   `force-submit.json`  存在 = 立刻交卷
//   `notice.json`        `{"text":"还有 10 分钟"}` = 广播一句话
// 这两个文件的存在本身就是开关：投进去生效，删掉就恢复。

async function readControl(config: ServerConfig, name: string): Promise<string | null> {
  try {
    return await readTextFile(join(config.dataRoot, name))
  } catch {
    return null
  }
}

async function heartbeat(ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { config, run, tokens, presence } = ctx

  const token = bearerOf(req.headers.authorization)
  if (token === null) return sendErr(res, 401, { code: 'unauth', message: '缺少 token' })
  const verified = verifyToken(tokens, token)
  if (!verified.ok) {
    return sendErr(res, 401, {
      code: verified.code,
      message: verified.code === 'token-revoked' ? '会话已被注销，请重新登录' : 'token 无效，请重新登录',
      ...(verified.reason === undefined ? {} : { reason: verified.reason }),
    })
  }
  const studentId = verified.record.studentId

  // body 可以什么都没有（老客户端就不带）；读坏了也不该让心跳失败
  let push: HeartbeatPush = {}
  try {
    push = await readJsonBody<HeartbeatPush>(req, HEARTBEAT_LIMIT)
  } catch {
    push = {}
  }

  const now = new Date()
  presence.noteHeartbeat(
    studentId,
    {
      entered: push.entered === true,
      submitting: push.submitting === true,
      ...(typeof push.machineName === 'string' ? { machineName: push.machineName } : {}),
    },
    now,
  )

  const nowMs = now.getTime()
  const phase: HeartbeatResult['phase'] =
    nowMs < startMsOf(run) ? 'before-start' : nowMs > endMsOf(run) ? 'ended' : 'in-exam'

  const receipt = await readReceipt(config, studentId)
  const commands: HeartbeatCommand[] = []

  // 已交卷就不用再催了
  if (receipt === null) {
    if ((await readControl(config, 'force-submit.json')) !== null) {
      commands.push({ type: 'force-submit', reason: 'timeup' })
    }
  }

  // 公告：**每条心跳都带当前状态**，没有公告就带空串。
  // 空串 = 撤下：客户端收到会把横幅删掉。以前"没有就不发"，于是老师清空后
  // 客户端那条旧公告永远留着（撤不掉）。一条短字符串，成本可忽略。
  const noticeRaw = await readControl(config, 'notice.json')
  let noticeText = ''
  if (noticeRaw !== null) {
    try {
      const parsed = JSON.parse(noticeRaw) as { text?: unknown }
      noticeText = typeof parsed.text === 'string' ? parsed.text.trim() : ''
    } catch {
      // 文件写坏了就当没有，不要把学生卡住
    }
  }
  commands.push({ type: 'notice', text: noticeText })

  sendOk(res, {
    status: run.status,
    startAt: run.startAt,
    phase,
    endAt: run.endAt,
    received: receipt !== null,
    commands,
    autosubmitJitterSec: config.autosubmitJitterSec,
  } satisfies HeartbeatResult)
}

// ── 已交卷判断 ─────────────────────────────────────────

async function readReceipt(config: ServerConfig, studentId: string): Promise<SubmitReceipt | null> {
  const path = join(submissionDirOf(config, studentId), 'receipt.json')
  try {
    const parsed = JSON.parse(await readTextFile(path)) as SubmitReceipt
    return typeof parsed?.receiptId === 'string' ? parsed : null
  } catch {
    return null
  }
}

void main().catch((err: unknown) => {
  // 启动失败的错都是给老师看的（缺 run.json、试卷不合法、端口被占），不要甩栈
  console.error(`[server] 启动失败：${(err as Error).message}`)
  process.exit(1)
})
