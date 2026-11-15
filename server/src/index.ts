/**
 * 收卷服务入口（D-1：认证与发卷）。
 *
 * 已实现：`GET /api/meta`、`POST /api/login`、`GET /api/paper`
 * 未实现：`POST /api/submit`（D-2，目前返回 501，好让客户端立刻失败而不是假装成功）
 *
 * 这个进程**一行学生代码都不跑**——判题是另一个程序的事（ADR-010）。
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readTextFile } from './file.ts'
import { join } from 'node:path'
import {
  mergePolicy,
  type ExamPolicy,
  type HeartbeatCommand,
  type HeartbeatResult,
  type SubmitReceipt,
} from '@hust-exam/shared'
import { bearerOf, issueToken, loadTokens, saveTokens, type TokenStore } from './auth.ts'
import { loadConfig, submissionDirOf, type ServerConfig } from './config.ts'
import { handlePreflight, readJsonBody, sendErr, sendOk } from './http.ts'
import { loadPaper, type LoadedPaper } from './paper.ts'
import { loadRoster, type RosterEntry } from './roster.ts'
import { handleSubmit, recoverReceipts } from './submit.ts'

interface Context {
  config: ServerConfig
  paper: LoadedPaper
  roster: Map<string, RosterEntry>
  tokens: TokenStore
  policy: ExamPolicy
}

const JSON_LIMIT = 256 * 1024

async function main(): Promise<void> {
  const config = loadConfig()
  const paper = await loadPaper(config)
  const roster = await loadRoster(config)
  const tokens = await loadTokens(config)
  const policy = mergePolicy(paper.paper.policy)

  const ctx: Context = { config, paper, roster, tokens, policy }
  // 上次在 rename 之后、写回执之前崩掉的，这里补上
  const fixed = await recoverReceipts(config)
  if (fixed > 0) console.log(`[server] 补了 ${fixed} 张回执`)
  printBanner(ctx)

  const http = createServer((req, res) => {
    void route(ctx, req, res).catch((err: unknown) => {
      console.error('[server] 未捕获错误：', err)
      if (!res.headersSent) sendErr(res, 500, { code: 'internal', message: (err as Error).message })
    })
  })

  http.listen(config.port, config.host, () => {
    console.log(`[server] 监听 http://${config.host}:${config.port}`)
    console.log(`[server] 提示：客户端首页连的地址要写成 http://<本机IP>:${config.port}`)
  })
}

async function route(ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = req.method ?? 'GET'
  const url = new URL(req.url ?? '/', 'http://localhost')
  const path = url.pathname

  if (method === 'OPTIONS') return handlePreflight(res)

  if (method === 'GET' && path === '/api/meta') return meta(ctx, res)
  if (method === 'POST' && path === '/api/login') return login(ctx, req, res)
  if (method === 'GET' && path === '/api/paper') return paperOf(ctx, req, res)
  if (method === 'POST' && path === '/api/submit') return handleSubmit(ctx, req, res)
  if (method === 'POST' && path === '/api/heartbeat') return heartbeat(ctx, req, res)

  return sendErr(res, 404, { code: 'no-such-exam', message: `没有这个接口：${method} ${path}` })
}

// ── GET /api/meta ──────────────────────────────────────
//
// 登录前就能拿到，所以**绝对不含题目**。带了题就等于登录前能看卷。

function meta(ctx: Context, res: ServerResponse): void {
  const { paper, config, policy } = ctx
  sendOk(res, {
    serverName: '机房考试服务器',
    protocol: 1,
    exam: {
      examId: paper.paper.examId,
      title: paper.paper.title,
      startAt: paper.paper.startAt,
      endAt: paper.paper.endAt,
      paperSha256: paper.sha256,
      questionCount: paper.questionCount,
      sectionCount: paper.sectionCount,
      policySummary: {
        compile: policy.compile,
        run: policy.run,
        test: policy.test,
        hint: policy.hint,
        paste: policy.paste,
        debug: policy.debug,
      },
      autosubmitJitterSec: config.autosubmitJitterSec,
    },
  })
}

// ── POST /api/login ────────────────────────────────────

interface LoginBody {
  studentId?: unknown
  password?: unknown
}

async function login(ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
  let body: LoginBody
  try {
    body = await readJsonBody<LoginBody>(req, JSON_LIMIT)
  } catch (err) {
    return sendErr(res, 400, { code: 'bad-request', message: (err as Error).message })
  }

  const studentId = String(body.studentId ?? '').trim()
  const password = String(body.password ?? '')
  if (studentId === '') return sendErr(res, 400, { code: 'bad-request', message: '学号不能为空' })
  if (password === '') return sendErr(res, 400, { code: 'bad-request', message: '密码不能为空' })

  const entry = ctx.roster.get(studentId)
  // 不区分"没这个人"和"密码错"：别给学生一个枚举学号的接口
  if (entry === undefined || entry.password !== password) {
    return sendErr(res, 401, { code: 'unauth', message: '学号或密码不对' })
  }

  const token = issueToken()
  ctx.tokens.tokens.set(token, { studentId, issuedAt: new Date().toISOString() })
  const list = ctx.tokens.byStudent.get(studentId) ?? []
  list.push(token)
  ctx.tokens.byStudent.set(studentId, list)
  await saveTokens(ctx.config, ctx.tokens)

  const receipt = await readReceipt(ctx.config, studentId)
  sendOk(res, {
    token,
    student: { studentId: entry.studentId, name: entry.name },
    alreadySubmitted: receipt !== null,
    ...(receipt !== null ? { receipt } : {}),
  })
}

// ── GET /api/paper ─────────────────────────────────────

async function paperOf(ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const token = bearerOf(req.headers.authorization)
  if (token === null) return sendErr(res, 401, { code: 'unauth', message: '缺少 token' })

  const record = ctx.tokens.tokens.get(token)
  if (record === undefined) return sendErr(res, 401, { code: 'unauth', message: 'token 无效，请重新登录' })

  const now = Date.now()
  const { paper } = ctx
  const openFrom = paper.startMs - ctx.config.openBeforeMin * 60_000
  if (now < openFrom) {
    return sendErr(res, 403, {
      code: 'too-early',
      message: `还没到开放时间（${new Date(openFrom).toLocaleString('zh-CN')} 才可拉卷）`,
    })
  }
  if (now > paper.endMs) {
    return sendErr(res, 403, { code: 'exam-ended', message: '本场考试已结束' })
  }

  const receipt = await readReceipt(ctx.config, record.studentId)
  if (receipt !== null) {
    return sendErr(res, 409, { code: 'already-submitted', message: '该学号已交卷', receipt })
  }

  sendOk(res, { paper: paper.paper })
}

// ── POST /api/heartbeat ────────────────────────────────
//
// 客户端在考试期每 10 秒问一次：校时 + 取指令 + 查"服务端到底收到我的卷没有"。
//
// 指令来源是**数据根下的两个文件**，老师/运维手工投，不需要管理后台：
//   `force-submit.json`  存在 = 立刻交卷（应急提前收卷）
//   `notice.json`        `{"text":"还有 10 分钟"}` = 广播一句话
// 这两个文件的存在本身就是开关：投进去生效，删掉就恢复。考完记得删。

async function readControl(config: ServerConfig, name: string): Promise<string | null> {
  try {
    return await readTextFile(join(config.dataRoot, name))
  } catch {
    return null
  }
}

async function heartbeat(ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const token = bearerOf(req.headers.authorization)
  if (token === null) return sendErr(res, 401, { code: 'unauth', message: '缺少 token' })
  const record = ctx.tokens.tokens.get(token)
  if (record === undefined) return sendErr(res, 401, { code: 'unauth', message: 'token 无效，请重新登录' })

  const now = Date.now()
  const { paper, config } = ctx
  const phase: HeartbeatResult['phase'] =
    now < paper.startMs ? 'before-start' : now > paper.endMs ? 'ended' : 'in-exam'

  const receipt = await readReceipt(config, record.studentId)
  const commands: HeartbeatCommand[] = []

  // 已交卷就不用再催了
  if (receipt === null) {
    if ((await readControl(config, 'force-submit.json')) !== null) {
      commands.push({ type: 'force-submit', reason: 'timeup' })
    }
  }

  const noticeRaw = await readControl(config, 'notice.json')
  if (noticeRaw !== null) {
    try {
      const parsed = JSON.parse(noticeRaw) as { text?: unknown }
      const text = typeof parsed.text === 'string' ? parsed.text.trim() : ''
      if (text !== '') commands.push({ type: 'notice', text })
    } catch {
      // 文件写坏了就当没有，不要把学生卡住
    }
  }

  sendOk(res, {
    phase,
    endAt: paper.paper.endAt,
    received: receipt !== null,
    commands,
    autosubmitJitterSec: config.autosubmitJitterSec,
  } satisfies HeartbeatResult)
}

// ── 已交卷判断 ─────────────────────────────────────────

async function readReceipt(config: ServerConfig, studentId: string): Promise<SubmitReceipt | null> {
  const path = join(submissionDirOf(config, studentId), 'receipt.json')
  try {
    const text = await readTextFile(path)
    const parsed = JSON.parse(text) as SubmitReceipt
    return typeof parsed?.receiptId === 'string' ? parsed : null
  } catch {
    return null
  }
}

// ── 启动自检输出 ───────────────────────────────────────

function printBanner(ctx: Context): void {
  const { paper, config, roster } = ctx
  const now = Date.now()
  const fmt = (ms: number) => new Date(ms).toLocaleString('zh-CN')

  console.log('')
  console.log(`[server] 考试   ${paper.paper.title}`)
  console.log(`[server] 场次   ${paper.paper.examId}`)
  console.log(`[server] 开考   ${fmt(paper.startMs)}`)
  console.log(`[server] 结束   ${fmt(paper.endMs)}`)
  console.log(`[server] 名单   ${roster.size} 人`)
  console.log(`[server] 试卷   ${paper.paper.examId}-paper.json`)
  console.log(`[server]        sha256 ${paper.sha256.slice(0, 12)}…  满分 ${paper.maxTotal}  ${paper.sectionCount} 部分 / ${paper.questionCount} 题`)
  console.log(`[server] 数据   ${config.dataRoot}`)
  console.log(`[server] 错峰   ${config.autosubmitJitterSec} 秒`)

  if (now < paper.startMs - config.openBeforeMin * 60_000) {
    console.log(`[server] ⚠ 现在还没开考，拉卷会被拒（403 too-early）`)
  } else if (now > paper.endMs) {
    console.log(`[server] ⚠ 本场考试已结束，拉卷会被拒（403 exam-ended）`)
  } else {
    console.log(`[server] ✓ 现在可以考试，剩余 ${Math.max(0, Math.floor((paper.endMs - now) / 60000))} 分钟`)
  }
  console.log('')
}

void main().catch((err: unknown) => {
  console.error(`[server] 启动失败：${(err as Error).message}`)
  process.exit(1)
})
