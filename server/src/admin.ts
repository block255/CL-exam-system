/**
 * 管理接口：`/admin/*`。
 *
 * **独立端口，只绑 `127.0.0.1`**（默认 8081）——学生连的 8080 上根本没有这些路径。
 * "只本机"靠 socket 绑定做到，不靠代码判断来源 IP（`服务端/架构.md` §8.1）。
 *
 * 两道闸：
 *   1. **口令**：管理端壳生成、经 `HUST_EXAM_ADMIN_TOKEN` 传进来。没有就一律 403。
 *   2. **状态**：每个动作先看前置状态（`run.ts` 里的 `can*`）。界面上是灰按钮，这里是最后一道。
 *
 * 数据面是**轮询**：页面每秒拉 `state` 与 `students`，不做推送（§8.2）。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AdminBatchResult,
  AdminExportResult,
  AdminState,
  StudentPhase,
} from '@hust-exam/shared'
import { appendAudit } from './audit.ts'
import { revokeAll, revokeStudent, saveTokens } from './auth.ts'
import { buildBatch, readLatestBatch } from './batch.ts'
import { tickRun, type Context } from './context.ts'
import { handlePreflight, readJsonBody, sendErr, sendOk } from './http.ts'
import { Presence } from './presence.ts'
import {
  canForceStart,
  canForceSubmit,
  canPublish,
  canUnpublish,
  collectionOf,
  markedEnded,
  markedPublished,
  markedStarted,
  markedUnpublished,
  saveRun,
} from './run.ts'
import { SERVER_VERSION } from './version.ts'

const JSON_LIMIT = 16 * 1024

export function createAdminServer(ctx: Context): Server {
  return createServer((req, res) => {
    void handle(ctx, req, res).catch((err: unknown) => {
      console.error('[admin] 未捕获错误：', err)
      if (!res.headersSent) sendErr(res, 500, { code: 'internal', message: (err as Error).message })
    })
  })
}

async function handle(ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = req.method ?? 'GET'
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const path = url.pathname

  if (method === 'OPTIONS') return handlePreflight(res)
  if (!requireToken(ctx, req, res)) return

  await tickRun(ctx)

  if (method === 'GET' && path === '/admin/state') return stateOf(ctx, res)
  if (method === 'GET' && path === '/admin/students') {
    return sendOk(res, ctx.presence.snapshot(ctx.roster, ctx.tokens, new Date()))
  }
  if (method === 'POST' && path === '/admin/prepare') return prepare(ctx, res)
  if (method === 'POST' && path === '/admin/unpublish') return unpublish(ctx, res)
  if (method === 'POST' && path === '/admin/start') return start(ctx, res)
  if (method === 'POST' && path === '/admin/reschedule') return reschedule(ctx, req, res)
  if (method === 'POST' && path === '/admin/force-submit') return forceSubmit(ctx, res)
  if (method === 'POST' && path === '/admin/notice') return notice(ctx, req, res)
  if (method === 'POST' && path === '/admin/kick') return kick(ctx, req, res)
  if (method === 'POST' && path === '/admin/batch') return batch(ctx, res)
  if (method === 'POST' && path === '/admin/export') return exportCsv(ctx, res)
  if (method === 'POST' && path === '/admin/shutdown') return shutdown(ctx, res)

  return sendErr(res, 404, { code: 'no-such-exam', message: `没有这个管理接口：${method} ${path}` })
}

/**
 * 让服务自己退出（管理端关窗口时用）。
 *
 * 为什么不在壳里直接 `taskkill`：**接上**一个不是本面板拉起的服务时（崩溃后重开面板，
 * §8.2），壳手里没有那个进程的子进程句柄。让服务自己走优雅退出这条路，
 * 两种情况用同一个口子。
 */
async function shutdown(ctx: Context, res: ServerResponse): Promise<void> {
  // 关面板 = 中止这场：先把会话全作废（客户端下次心跳拿到 401 `stopped`），再退出。
  // **不要依赖 `/admin/unpublish` 顺手吊销**：它现在只允许 `ready`，running/ended 关窗时会被 409 挡掉。
  const revoked = revokeAll(ctx.tokens, 'stopped', new Date())
  await saveTokens(ctx.config, ctx.tokens)
  await appendAudit(ctx.config, '停止服务', `管理端请求退出（吊销 ${revoked} 个会话）`)
  sendOk(res, { stopping: true })
  // 先把响应发出去再退，否则壳那边会看到"连接被重置"
  setTimeout(() => {
    console.log('[server] 管理端要求退出')
    process.exit(0)
  }, 80).unref()
}

/**
 * 口令校验。
 *
 * 空口令时返回 403 而不是 401：那种情况是**服务不是管理端拉起来的**
 * （老师手动 `node server/src/index.ts`），说"口令不对"会让人以为记错密码了。
 */
function requireToken(ctx: Context, req: IncomingMessage, res: ServerResponse): boolean {
  if (ctx.config.adminToken === '') {
    sendErr(res, 403, {
      code: 'forbidden',
      message: '服务端没有管理凭证（应由管理端拉起；手动起服务时管理接口不可用）',
    })
    return false
  }
  const given = String(req.headers['x-admin-token'] ?? '')
  if (given !== ctx.config.adminToken) {
    sendErr(res, 401, { code: 'unauth', message: '管理口令不对' })
    return false
  }
  return true
}

async function stateOf(ctx: Context, res: ServerResponse): Promise<void> {
  const now = new Date()
  const rows = ctx.presence.snapshot(ctx.roster, ctx.tokens, now)
  const state: AdminState = {
    run: ctx.run,
    counts: Presence.counts(rows),
    batch: await readLatestBatch(ctx.config),
    collection: collectionOf(ctx.run, now),
    server: {
      port: ctx.config.port,
      adminPort: ctx.config.adminPort,
      host: ctx.config.host,
      dataRoot: ctx.config.dataRoot,
      version: SERVER_VERSION,
      publishedAt: ctx.run.publishedAt,
    },
  }
  sendOk(res, state)
}

function wrongStatus(ctx: Context, res: ServerResponse, action: string): void {
  sendErr(res, 409, {
    code: 'wrong-status',
    message: `当前是「${statusText(ctx.run.status)}」，不能${action}`,
  })
}

function statusText(status: string): string {
  return status === 'idle' ? '未就绪' : status === 'ready' ? '已发布' : status === 'running' ? '已开考' : '已结束'
}

// ── 六个动作 ─────────────────────────────────────────────

async function prepare(ctx: Context, res: ServerResponse): Promise<void> {
  if (!canPublish(ctx.run)) return wrongStatus(ctx, res, '再次发布')
  ctx.run = markedPublished(ctx.run, new Date())
  await saveRun(ctx.config, ctx.run)
  await appendAudit(ctx.config, '准备开始考试', `场次 ${ctx.run.examId}`)
  sendOk(res, ctx.run)
}

async function unpublish(ctx: Context, res: ServerResponse): Promise<void> {
  if (!canUnpublish(ctx.run)) return wrongStatus(ctx, res, '撤销发布')
  const revoked = revokeAll(ctx.tokens, 'stopped', new Date())
  await saveTokens(ctx.config, ctx.tokens)
  ctx.run = markedUnpublished(ctx.run)
  await saveRun(ctx.config, ctx.run)
  await appendAudit(ctx.config, '撤销发布', `吊销 ${revoked} 个会话`)
  sendOk(res, { run: ctx.run, revoked })
}

async function start(ctx: Context, res: ServerResponse): Promise<void> {
  if (!canForceStart(ctx.run)) return wrongStatus(ctx, res, '强制开始考试')
  ctx.run = markedStarted(ctx.run, new Date())
  await saveRun(ctx.config, ctx.run)
  await appendAudit(ctx.config, '强制开始考试', `开考时刻改为 ${ctx.run.startAt}`)
  sendOk(res, ctx.run)
}

/**
 * 「改时间」：`ready` 时开考/结束都能改，`running` 时**只能改结束**。
 *
 * 为什么 running 不许改开考：客户端靠 `startAt` 判"开考了没"。已经开考的人虽然
 * 已经翻进答题页，但把 `startAt` 推到未来会让状态机与客户端判断打架
 * （状态还是 `running`，而待考/翻页判据说"还没开始"）。要提前开考用「强制开始考试」，
 * 要延长时间就改 `endAt`——心跳会把新的 `endAt` 带下去，学生的剩余时间跟着变。
 */
async function reschedule(ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (ctx.run.status === 'idle') return wrongStatus(ctx, res, '改时间（先发布）')
  if (ctx.run.status === 'ended') return wrongStatus(ctx, res, '改时间')

  let body: { startAt?: unknown; endAt?: unknown }
  try {
    body = await readJsonBody<{ startAt?: unknown; endAt?: unknown }>(req, JSON_LIMIT)
  } catch (err) {
    return sendErr(res, 400, { code: 'bad-request', message: (err as Error).message })
  }

  const currentStart = Date.parse(ctx.run.startAt)
  const nextStart = body.startAt === undefined ? currentStart : Date.parse(String(body.startAt))
  const nextEnd = body.endAt === undefined ? Date.parse(ctx.run.endAt) : Date.parse(String(body.endAt))
  if (Number.isNaN(nextStart) || Number.isNaN(nextEnd)) {
    return sendErr(res, 400, { code: 'bad-request', message: '时间格式不对' })
  }
  if (ctx.run.status === 'running' && nextStart !== currentStart) {
    return sendErr(res, 409, {
      code: 'wrong-status',
      message: '已经开考，开考时刻不能改；只能改结束时刻',
    })
  }
  if (nextEnd <= nextStart) {
    return sendErr(res, 400, { code: 'bad-request', message: '结束时刻必须晚于开考时刻' })
  }

  const before = `${ctx.run.startAt} → ${ctx.run.endAt}`
  ctx.run = {
    ...ctx.run,
    startAt: new Date(nextStart).toISOString(),
    endAt: new Date(nextEnd).toISOString(),
  }
  await saveRun(ctx.config, ctx.run)
  await appendAudit(ctx.config, '改时间', `${before} 改为 ${ctx.run.startAt} → ${ctx.run.endAt}`)
  sendOk(res, ctx.run)
}

async function forceSubmit(ctx: Context, res: ServerResponse): Promise<void> {
  if (!canForceSubmit(ctx.run)) return wrongStatus(ctx, res, '强制收卷')

  const before = ctx.presence.snapshot(ctx.roster, ctx.tokens, new Date())
  const pending = before.filter((row) => row.phase !== 'submitted').length

  ctx.run = markedEnded(ctx.run, new Date())
  await saveRun(ctx.config, ctx.run)

  // 文件开关同时留着当后路：面板挂了还能手工投（部署.md §12）
  await writeControl(ctx, 'force-submit.json', { reason: 'timeup', at: new Date().toISOString() })
  await appendAudit(ctx.config, '强制收卷', `${pending} 人未交`)
  sendOk(res, { run: ctx.run, pending })
}

async function notice(ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
  let body: { text?: unknown }
  try {
    body = await readJsonBody<{ text?: unknown }>(req, JSON_LIMIT)
  } catch (err) {
    // 请求体读不出来是调用方的问题（400），不是服务端故障（500）
    return sendErr(res, 400, { code: 'bad-request', message: (err as Error).message })
  }
  const text = typeof body.text === 'string' ? body.text.trim() : ''

  if (text === '') {
    await unlink(join(ctx.config.dataRoot, 'notice.json')).catch(() => undefined)
    await appendAudit(ctx.config, '撤下公告')
    return sendOk(res, { text: null })
  }

  await writeControl(ctx, 'notice.json', { text })
  await appendAudit(ctx.config, '公告', text)
  sendOk(res, { text })
}

async function kick(ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
  let body: { studentId?: unknown }
  try {
    body = await readJsonBody<{ studentId?: unknown }>(req, JSON_LIMIT)
  } catch (err) {
    return sendErr(res, 400, { code: 'bad-request', message: (err as Error).message })
  }
  const studentId = String(body.studentId ?? '').trim()
  if (studentId === '') return sendErr(res, 400, { code: 'bad-request', message: '缺少 studentId' })
  if (!ctx.roster.has(studentId)) {
    return sendErr(res, 400, { code: 'bad-request', message: `名单里没有 ${studentId}` })
  }

  const revoked = revokeStudent(ctx.tokens, studentId, 'kicked', new Date())
  await saveTokens(ctx.config, ctx.tokens)
  await appendAudit(ctx.config, '注销会话', `${studentId}（${revoked} 个）`)
  sendOk(res, { studentId, revoked })
}

async function batch(ctx: Context, res: ServerResponse): Promise<void> {
  const outDir = (ctx.run.batchDir ?? '').trim()
  if (outDir === '') {
    return sendErr(res, 400, {
      code: 'bad-request',
      message: '这个场次没有批次包位置：回场次页选一个目录，再重打',
    })
  }
  try {
    const out = await buildBatch({
      dataRoot: ctx.config.dataRoot,
      outDir,
      examId: ctx.run.examId,
      paperTitle: ctx.paper.paper.title,
      paperSha256: ctx.paper.sha256,
      paperBytes: ctx.paper.bytes,
      roster: ctx.roster,
    })
    await appendAudit(ctx.config, '打批次包', `${out.path}（${out.submitted} 份 / ${out.bytes} 字节）`)
    const data: AdminBatchResult = {
      path: out.path,
      bytes: out.bytes,
      submitted: out.submitted,
      roster: out.roster,
      batchId: out.batchId,
      at: out.at,
    }
    sendOk(res, data)
  } catch (err) {
    // 一份都没交、导出目录被拔掉：这是正常操作失误，不是服务端故障
    sendErr(res, 400, { code: 'bad-request', message: (err as Error).message })
  }
}

const PHASE_TEXT: Record<StudentPhase, string> = {
  absent: '未登录',
  'not-started': '未开考',
  'in-exam': '考试中',
  submitting: '交卷中',
  submitted: '已交卷',
}

/**
 * 导出名单状态表。
 *
 * 写文件而不是让浏览器下载：管理端页面在壳里（`file://`），
 * 直接给个路径，老师用资源管理器拿——和批次包一个待遇。
 *
 * **带 BOM**：不带的话 Excel 会把中文认成乱码，老师第一眼就以为导坏了。
 */
async function exportCsv(ctx: Context, res: ServerResponse): Promise<void> {
  const rows = ctx.presence.snapshot(ctx.roster, ctx.tokens, new Date())
  const header = ['学号', '姓名', '状态', '登录时间', '机器', '交卷时间', '是否迟到']
  const lines = rows.map((row) =>
    [
      row.studentId,
      row.name,
      PHASE_TEXT[row.phase],
      clockOf(row.loginAt),
      row.machineName ?? '',
      clockOf(row.submittedAt),
      row.late === null ? '' : row.late ? '迟到' : '否',
    ]
      .map(csvCell)
      .join(','),
  )

  const path = join(ctx.config.dataRoot, `roster-${stampOf(new Date())}.csv`)
  const text = `\uFEFF${[header.join(','), ...lines].join('\r\n')}\r\n`
  await writeFile(path, text, 'utf8')
  await appendAudit(ctx.config, '导出名单状态表', path)

  const data: AdminExportResult = { path, rows: rows.length }
  sendOk(res, data)
}

/** CSV 里带逗号/引号/换行的字段要包起来 */
function csvCell(value: string): string {
  if (!/[",\r\n]/.test(value)) return value
  return `"${value.replace(/"/g, '""')}"`
}

function clockOf(iso: string | null): string {
  if (iso === null) return ''
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return ''
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function stampOf(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`
}

/** 写数据根下的控制文件（`force-submit.json` / `notice.json`）*/
async function writeControl(ctx: Context, name: string, body: unknown): Promise<void> {
  await writeFile(join(ctx.config.dataRoot, name), `${JSON.stringify(body, null, 2)}\n`, 'utf8')
}
