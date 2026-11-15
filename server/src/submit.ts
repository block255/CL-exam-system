/**
 * 收卷：`POST /api/submit`。
 *
 * 这一份代码的价值只有一句话：**学生走了，答案还在**。
 * 所以顺序是死的：收完 → 校验 → 落盘 → fsync → 才回 ACK。
 *
 * 设计对齐 `服务端/数据落盘.md` §2 的"收卷八步"。
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile, open } from 'node:fs/promises'
import { join } from 'node:path'
import type { IncomingMessage } from 'node:http'
import { unzipSync } from 'fflate'
import type { RunConfig, SubmissionPackage, SubmitReceipt } from '@hust-exam/shared'
import { bearerOf, verifyToken, type TokenStore } from './auth.ts'
import { safeSegment, submissionDirOf, type ServerConfig } from './config.ts'
import { writeFileAtomic } from './file.ts'
import { sendErr, sendOk } from './http.ts'
import type { LoadedPaper } from './paper.ts'
import type { Presence } from './presence.ts'

/** 迟到判定：超过结束时刻这么多秒才算迟到（给错峰窗口留余量） */
const LATE_MARGIN_SEC = 30

export interface SubmitContext {
  config: ServerConfig
  /** 时间轴与 examId 以场次为准（ADR-030）*/
  run: RunConfig
  paper: LoadedPaper
  tokens: TokenStore
  presence: Presence
}

export async function handleSubmit(ctx: SubmitContext, req: IncomingMessage, res: import('node:http').ServerResponse): Promise<void> {
  const { config, paper, tokens, run, presence } = ctx

  // ── 1. 校验 token 与请求头 ────────────────────────────
  const token = bearerOf(req.headers.authorization)
  if (token === null) return sendErr(res, 401, { code: 'unauth', message: '缺少 token' })
  const verified = verifyToken(tokens, token)
  if (!verified.ok) {
    return sendErr(res, 401, {
      code: verified.code,
      message:
        verified.code === 'token-revoked' ? '该学号的会话已被注销，请重新登录' : 'token 无效，请重新登录',
      ...(verified.reason === undefined ? {} : { reason: verified.reason }),
    })
  }
  const record = verified.record

  const submissionId = String(req.headers['x-submission-id'] ?? '').trim()
  if (submissionId === '') return sendErr(res, 400, { code: 'bad-request', message: '缺少 X-Submission-Id' })
  if (!/^[A-Za-z0-9-]{8,64}$/.test(submissionId)) {
    return sendErr(res, 400, { code: 'bad-request', message: 'X-Submission-Id 格式不对' })
  }

  // ── 2. 幂等：同一份重传直接给同一张回执 ────────────────
  const existing = await readReceipt(config, record.studentId)
  if (existing !== null) {
    if (existing.submissionId === submissionId) {
      return sendOk(res, existing)
    }
    return sendErr(res, 409, {
      code: 'already-submitted',
      message: '该学号已经交过卷了',
      receipt: existing,
    })
  }

  // ── 3. 流式收 body 到临时文件，并 fsync ────────────────
  const limitBytes = config.maxUploadMb * 1024 * 1024
  const tmpDir = join(config.dataRoot, 'tmp')
  await mkdir(tmpDir, { recursive: true })
  const partPath = join(tmpDir, `${safeSegment(record.studentId)}-${submissionId}.part`)

  let total = 0
  try {
    const handle = await open(partPath, 'w')
    try {
      for await (const chunk of req) {
        const buf = chunk as Buffer
        total += buf.length
        if (total > limitBytes) throw new Error(`超过 ${config.maxUploadMb} MB`)
        await handle.write(buf)
      }
      // 不 fsync 就 ACK 的话，断电后可能拿到长度对但内容是零的文件
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch (err) {
    await rm(partPath, { force: true })
    return sendErr(res, 413, { code: 'too-large', message: `提交包收不下：${(err as Error).message}` })
  }

  if (total === 0) {
    await rm(partPath, { force: true })
    return sendErr(res, 400, { code: 'bad-request', message: '提交包是空的' })
  }

  // ── 4. 解出 submission.json 并校验 ────────────────────
  let pkg: SubmissionPackage
  try {
    const bytes = await readFile(partPath)
    const entries = unzipSync(new Uint8Array(bytes))
    const json = entries['submission.json']
    if (json === undefined) throw new Error('包里没有 submission.json')
    pkg = JSON.parse(new TextDecoder().decode(json)) as SubmissionPackage
  } catch (err) {
    await rm(partPath, { force: true })
    return sendErr(res, 400, { code: 'bad-request', message: `提交包读不出来：${(err as Error).message}` })
  }

  if (pkg.contract !== 'submission') {
    await rm(partPath, { force: true })
    return sendErr(res, 400, { code: 'bad-request', message: `contract 应为 submission，实际是 ${String(pkg.contract)}` })
  }
  if (pkg.submissionId !== submissionId) {
    await rm(partPath, { force: true })
    return sendErr(res, 400, { code: 'bad-request', message: '包里的 submissionId 与请求头不一致' })
  }
  if (pkg.studentId !== record.studentId) {
    await rm(partPath, { force: true })
    return sendErr(res, 403, { code: 'forbidden', message: '学号与 token 不符' })
  }
  if (pkg.examId !== run.examId) {
    await rm(partPath, { force: true })
    return sendErr(res, 400, { code: 'bad-request', message: `examId 不匹配（收到 ${pkg.examId}）` })
  }
  if (pkg.paperSha256 !== paper.sha256) {
    await rm(partPath, { force: true })
    return sendErr(res, 400, { code: 'bad-request', message: '试卷哈希不匹配（答的和我判的不是同一份卷）' })
  }

  // ── 5. 落盘：rename 到正式位置，再写副本与回执 ─────────
  const dir = submissionDirOf(config, record.studentId)
  await mkdir(dir, { recursive: true })
  const zipPath = join(dir, 'submission.zip')
  await rename(partPath, zipPath)

  await writeFileAtomic(join(dir, 'submission.json'), JSON.stringify(pkg, null, 2))

  const now = Date.now()
  const lateAfter = Date.parse(run.endAt) + (config.autosubmitJitterSec + LATE_MARGIN_SEC) * 1000
  const receipt: SubmitReceipt = {
    receiptId: `r-${safeSegment(record.studentId)}-${submissionId.slice(0, 8)}`,
    submissionId,
    receivedAt: new Date(now).toISOString(),
    late: now > lateAfter,
  }
  await writeFileAtomic(join(dir, 'receipt.json'), JSON.stringify(receipt, null, 2))
  // 监考页立刻能看到"这一行已交卷"（不用等它去读盘）
  presence.noteSubmitted(record.studentId, receipt.receivedAt, receipt.late)

  // ── 6. ACK：到这里才敢说"收到了" ──────────────────────
  const sha256 = createHash('sha256').update(await readFile(zipPath)).digest('hex')
  console.log(
    `[server] 收卷 ${record.studentId}  ${(total / 1024).toFixed(1)} KB  ${sha256.slice(0, 12)}…  ` +
      `${receipt.late ? '迟到' : '正常'}  回执 ${receipt.receiptId}`,
  )
  sendOk(res, receipt)
}

async function readReceipt(config: ServerConfig, studentId: string): Promise<SubmitReceipt | null> {
  const path = join(submissionDirOf(config, studentId), 'receipt.json')
  try {
    const text = await readFile(path, 'utf8')
    const parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as SubmitReceipt
    return typeof parsed?.receiptId === 'string' ? parsed : null
  } catch {
    return null
  }
}

/**
 * 启动时把 `submissions/` 里"有 zip 没回执"的补上。
 *
 * 收卷第 5 步做完 rename、第 6 步之前崩掉，就会留下这种状态。
 * 只看文件在不在，不做任何业务判断——补出来的回执里 submissionId 从包内读。
 */
export async function recoverReceipts(config: ServerConfig): Promise<number> {
  const root = join(config.dataRoot, 'submissions')
  let dirs: string[] = []
  try {
    const { readdir } = await import('node:fs/promises')
    dirs = (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return 0
  }

  let fixed = 0
  for (const dirName of dirs) {
    const dir = join(root, dirName)
    const receiptPath = join(dir, 'receipt.json')
    const zipPath = join(dir, 'submission.zip')
    try {
      await readFile(receiptPath)
      continue
    } catch {
      // 没有回执，看看有没有 zip
    }
    try {
      const bytes = await readFile(zipPath)
      const entries = unzipSync(new Uint8Array(bytes))
      const json = entries['submission.json']
      if (json === undefined) continue
      const pkg = JSON.parse(new TextDecoder().decode(json)) as SubmissionPackage
      const receipt: SubmitReceipt = {
        receiptId: `r-${dirName}-${String(pkg.submissionId).slice(0, 8)}`,
        submissionId: String(pkg.submissionId),
        receivedAt: new Date().toISOString(),
        late: false,
      }
      await writeFileAtomic(receiptPath, JSON.stringify(receipt, null, 2))
      await writeFile(join(dir, 'submission.json'), JSON.stringify(pkg, null, 2), 'utf8')
      fixed += 1
      console.log(`[server] 补回执 ${dirName}（上次在 rename 之后、写回执之前崩了）`)
    } catch {
      // 连 zip 都读不出来就跳过，别让启动失败
    }
  }
  return fixed
}
