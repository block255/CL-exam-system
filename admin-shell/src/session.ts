/**
 * 场次文件：管理端在「准备开始考试」前后要写的那些东西。
 *
 * 这些活儿**都在壳里做**——服务端还没起的时候就已经要读试卷、写名单了。
 * 服务端启动后只认这些文件（`run.json` 之后由服务端写，见 `管理端.md` §6.1）。
 *
 * 一条纪律：**老师的原始文件只读**。这里只会往数据根里写副本，从不改动源文件。
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { RunConfig, RunStatus } from '@hust-exam/shared'

/**
 * 单文件原子写（先写 `.tmp`、fsync、再 rename）。
 *
 * 与服务端 `server/src/file.ts` 里那份是同一套做法——那是另一侧的代码，
 * 两处各十几行；合到一处要么让壳依赖服务端源码，要么让服务端依赖 Electron 包，都不划算。
 */
async function writeFileAtomic(path: string, text: string): Promise<void> {
  const tmp = `${path}.tmp`
  const handle = await open(tmp, 'w')
  try {
    await handle.writeFile(text, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(tmp, path)
}

async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
}

// ── 试卷 ────────────────────────────────────────────────

export interface PaperBrief {
  path: string
  fileName: string
  examId: string
  title: string
  /** 卷里写的默认时长（分钟）：准备开始考试时给时长输入框当默认值 */
  durationMin: number
  questionCount: number
  sectionCount: number
  maxTotal: number
  sha256: string
}

/**
 * 读一份试卷，够界面上那张卡片用就行。
 *
 * **只做浅校验**：真正说了算是服务端启动时的 `loadPaper`（它会拒绝启动）。
 * 这里校验太严反而挡掉"服务端能跑"的文件。
 */
export async function readPaperBrief(path: string): Promise<PaperBrief> {
  let bytes: Buffer
  try {
    bytes = await readFile(path)
  } catch {
    throw new Error(`读不了这个文件：${path}`)
  }

  const text = bytes.toString('utf8').replace(/^\uFEFF/, '')
  let paper: {
    contract?: unknown
    schema?: unknown
    examId?: unknown
    title?: unknown
    durationMin?: unknown
    sections?: unknown
  }
  try {
    paper = JSON.parse(text)
  } catch (err) {
    throw new Error(`这不是合法 JSON（${(err as Error).message}）`)
  }

  if (paper.contract !== 'paper') {
    throw new Error(`这不是试卷文件（contract 是 ${String(paper.contract)}，应该是 paper）`)
  }
  if (paper.schema === 1) {
    throw new Error('这份卷是旧版（schema 1）：开考/结束时刻已改由场次管、并新增了默认时长，请重新导出')
  }
  if (paper.schema !== 2) throw new Error(`不认识的试卷版本（schema=${String(paper.schema)}）`)

  const examId = String(paper.examId ?? '').trim()
  if (examId === '') throw new Error('试卷里没有 examId')
  const durationMin = Number(paper.durationMin)
  if (!Number.isInteger(durationMin) || durationMin < 1 || durationMin > 600) {
    throw new Error(`试卷里的默认时长 durationMin 应是 1~600 的整数，实际是 ${String(paper.durationMin)}`)
  }
  if (!Array.isArray(paper.sections) || paper.sections.length === 0) throw new Error('试卷里没有区段')

  let questionCount = 0
  let maxTotal = 0
  for (const section of paper.sections as { questions?: unknown }[]) {
    if (!Array.isArray(section.questions)) continue
    for (const question of section.questions as { subs?: unknown }[]) {
      questionCount += 1
      if (!Array.isArray(question.subs)) continue
      for (const sub of question.subs as { score?: unknown }[]) {
        maxTotal += Number(sub.score) || 0
      }
    }
  }

  return {
    path,
    fileName: basename(path),
    examId,
    title: String(paper.title ?? '').trim() || examId,
    durationMin,
    questionCount,
    sectionCount: paper.sections.length,
    maxTotal,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
}

/** 把选中的试卷拷进数据根，名字按约定 `<examId>-paper.json` */
export async function copyPaperInto(dataRoot: string, brief: PaperBrief): Promise<string> {
  await ensureDir(dataRoot)
  const target = join(dataRoot, `${brief.examId}-paper.json`)
  if (brief.path !== target) await copyFile(brief.path, target)
  return target
}

// ── 名单 ────────────────────────────────────────────────

export interface RosterStudentInput {
  studentId: string
  name: string
  password: string
}

/** 写 `students.json`（导入确认后立刻落盘，见 `管理端.md` §13.5）*/
export async function writeRoster(dataRoot: string, students: readonly RosterStudentInput[]): Promise<string> {
  await ensureDir(dataRoot)
  const target = join(dataRoot, 'students.json')
  const body = {
    students: students.map((s) => ({ studentId: s.studentId, name: s.name, password: s.password })),
  }
  await writeFileAtomic(target, `${JSON.stringify(body, null, 2)}\n`)
  return target
}

// ── 配置与场次 ──────────────────────────────────────────

/**
 * 写 `<数据根>\server.json`（进程级配置；`examId` 不在这里，见 ADR-030）。
 *
 * **只写管理端真正管得着、而且必须按场次写死的三项**：端口、监听地址、数据根。
 * 其余（`maxUploadMb` / `autosubmitJitterSec` / `openBeforeMin`）一律**不写** ——
 * 管理端没有它们的设置界面，写一份就是第二个默认值。2026-11-16 就是这么炸的：
 * 这里写死 `autosubmitJitterSec: 30`，服务端默认改成 8 之后，管理端开的每一场还是抖 30 秒。
 */
export async function writeServerConfig(dataRoot: string): Promise<string> {
  await ensureDir(dataRoot)
  const target = join(dataRoot, 'server.json')
  const body = {
    port: 8080,
    host: '0.0.0.0',
    dataRoot,
  }
  await writeFileAtomic(target, `${JSON.stringify(body, null, 2)}\n`)
  return target
}

export async function writeRun(dataRoot: string, run: RunConfig): Promise<void> {
  await ensureDir(dataRoot)
  await writeFileAtomic(join(dataRoot, 'run.json'), `${JSON.stringify(run, null, 2)}\n`)
}

export async function readRun(dataRoot: string): Promise<RunConfig | null> {
  try {
    const text = await readFile(join(dataRoot, 'run.json'), 'utf8')
    const run = JSON.parse(text.replace(/^\uFEFF/, '')) as RunConfig
    return typeof run.examId === 'string' && typeof run.status === 'string' ? run : null
  } catch {
    return null
  }
}

// ── 场次列表（只读）──────────────────────────────────────

/** 历史场次列表的一行：**只读文件**，不碰服务、不改任何东西 */
export interface SessionSummary {
  /** 这一场的文件夹（展开时显示，老师要能去资源管理器处理）*/
  dir: string
  name: string
  examId: string
  title: string
  status: RunStatus
  startAt: string
  endAt: string
  /** `submissions\` 里的回执数 */
  receipts: number
  /** 最近一次批次包（记录里的路径/时间/字节）；没打过是 null */
  batch: { path: string; at: string; bytes: number } | null
  /** 目录最后修改时间（排序用）*/
  updatedAt: string
}

/** 读数据根里所有"有 run.json"的子目录，按修改时间倒序 */
export async function listSessions(base: string): Promise<SessionSummary[]> {
  let entries: { name: string; isDirectory(): boolean }[] = []
  try {
    entries = await readdir(base, { withFileTypes: true })
  } catch {
    return []
  }

  const out: SessionSummary[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = join(base, entry.name)
    const run = await readRun(dir)
    if (run === null) continue

    const ledger = await probeLedger(dir)
    const batch = await readLatestBatchRecord(dir)
    const info = await stat(dir).catch(() => null)
    out.push({
      dir,
      name: entry.name,
      examId: run.examId,
      title: run.title ?? '',
      status: run.status,
      startAt: run.startAt,
      endAt: run.endAt,
      receipts: ledger.receipts,
      batch,
      updatedAt: info?.mtime.toISOString() ?? '',
    })
  }

  out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
  return out
}

/** 读 `batches\batch-*.json` 里最新的一条（名字里带时间戳，按名字倒序即可）*/
async function readLatestBatchRecord(dir: string): Promise<{ path: string; at: string; bytes: number } | null> {
  let names: string[]
  try {
    names = (await readdir(join(dir, 'batches'))).filter((n) => n.startsWith('batch-') && n.endsWith('.json')).sort()
  } catch {
    return null
  }
  const last = names[names.length - 1]
  if (last === undefined) return null
  try {
    const raw = JSON.parse(await readFile(join(dir, 'batches', last), 'utf8')) as {
      path?: unknown
      at?: unknown
      bytes?: unknown
    }
    if (typeof raw.path !== 'string') return null
    return {
      path: raw.path,
      at: typeof raw.at === 'string' ? raw.at : '',
      bytes: Number(raw.bytes) || 0,
    }
  } catch {
    return null
  }
}

/** 「准备开始考试」第 0 步：上一场的 token 一律作废（§6.1）*/
export async function clearTokens(dataRoot: string): Promise<boolean> {
  try {
    await rm(join(dataRoot, 'tokens.json'), { force: true })
    return true
  } catch {
    return false
  }
}

// ── 管理口令：跟数据根走（管理端.md §8.2）─────────────────
//
// 起服务的入口不止一个（本面板、开发控制台、手动 node），口令要是只活在
// 某一方内存里，另一方的服务就调不动 /admin/*。放在数据根里谁都能读，换场次就换口令。

const ADMIN_TOKEN_FILE = 'admin-token.txt'

/** 读口令；文件不在 / 是空的 → `null` */
export async function readAdminToken(dataRoot: string): Promise<string | null> {
  try {
    const text = (await readFile(join(dataRoot, ADMIN_TOKEN_FILE), 'utf8')).replace(/^\uFEFF/, '').trim()
    return text === '' ? null : text
  } catch {
    return null
  }
}

/** 读口令，没有就**生成一份写盘**——谁先起服务谁定，之后所有入口都读它 */
export async function ensureAdminToken(dataRoot: string): Promise<string> {
  const existing = await readAdminToken(dataRoot)
  if (existing !== null) return existing
  await ensureDir(dataRoot)
  const token = randomBytes(16).toString('hex')
  await writeFileAtomic(join(dataRoot, ADMIN_TOKEN_FILE), `${token}\n`)
  return token
}

// ── 账本检查（自检里唯一不可逆的那一条）──────────────────

export interface LedgerProbe {
  /** `submissions\` 里的回执数 */
  receipts: number
  /** 账本为空 = 这个目录还能直接开新场次 */
  empty: boolean
}

export async function probeLedger(dataRoot: string): Promise<LedgerProbe> {
  let receipts = 0
  try {
    const dirs = await readdir(join(dataRoot, 'submissions'), { withFileTypes: true })
    for (const entry of dirs) {
      if (!entry.isDirectory()) continue
      try {
        await readFile(join(dataRoot, 'submissions', entry.name, 'receipt.json'))
        receipts += 1
      } catch {
        // 只有 zip 没有回执的不算
      }
    }
  } catch {
    // 没有 submissions 目录
  }

  return { receipts, empty: receipts === 0 }
}

/**
 * 「准备开始考试」前的那条自检。
 *
 * **同一个场次重新发布不算"占着目录"**：撤销发布之后目录里还留着上一批回执
 * （DEV0001 确实交过卷），这时再发布一次是**同一场考试**的继续，不该被拦。
 * 判据于是变成：目录里 `run.json` 的 `examId` 与本次相同 → 放行；
 * 不同（或没有 run.json 但有账本）→ 才拦——那才是"拿旧场次的目录开新场次"。
 */
export async function assertPristine(dataRoot: string, examId: string): Promise<void> {
  const run = await readRun(dataRoot)
  if (run !== null && run.examId === examId) return
  const ledger = await probeLedger(dataRoot)
  if (ledger.empty) return
  throw new Error(
    `这个数据目录里已有另一场（${run === null ? '没有 run.json' : run.examId}）的账本：` +
      `${ledger.receipts} 个回执。换一个空目录，或先「清空并重建」。`,
  )
}

/**
 * 「清空并重建」：把数据根里**本程序认得的东西**全删掉。
 *
 * 不删整个目录：万一老师把别的东西放在里面，`rm -rf` 一下就没了。
 * 只删下面这些名字——它们都是本程序产生的。
 */
const OWN_ENTRIES = [
  'run.json',
  'server.json',
  'students.json',
  'tokens.json',
  'admin-token.txt',
  'audit.jsonl',
  'notice.json',
  'force-submit.json',
  'submissions',
  'batches',
  'tmp',
]

export async function resetDataRoot(dataRoot: string): Promise<string[]> {
  const removed: string[] = []
  for (const name of OWN_ENTRIES) {
    const target = join(dataRoot, name)
    try {
      await rm(target, { recursive: true, force: true })
      removed.push(name)
    } catch {
      // 删不掉就跳过一个，最后一条会让发布失败，不会留下"以为清干净了"的状态
    }
  }
  // 试卷副本也删（老师原始文件在别处，不受影响）
  try {
    for (const name of await readdir(dataRoot)) {
      if (name.endsWith('-paper.json')) {
        await rm(join(dataRoot, name), { force: true })
        removed.push(name)
      }
    }
  } catch {
    // 目录读不了就算了
  }
  return removed
}

/** 目录里有没有我们认得的东西（判断"这是个空目录吗"）*/
export async function listDataRoot(dataRoot: string): Promise<string[]> {
  try {
    return await readdir(dataRoot)
  } catch {
    return []
  }
}

/** 给人看的状态名 */
export function statusText(status: RunStatus): string {
  return status === 'idle' ? '未就绪' : status === 'ready' ? '已发布' : status === 'running' ? '已开考' : '已结束'
}

/**
 * 默认场次（「准备开始考试」第 1 步写的初始值）。
 *
 * 开考时刻默认给 `now + 10 分钟`，时长用**卷里的默认时长**（`paper.durationMin`）——
 * 老师在界面上改，这些值只是"别让输入框空着"。
 *
 * `title` 是从卷里**抄**过来的副本：改卷不影响已经在考的场次。
 */
export function defaultRun(
  examId: string,
  title: string,
  paperFile: string,
  rosterFile: string,
  durationMin: number,
  batchDir: string,
): RunConfig {
  const start = new Date(Date.now() + 10 * 60_000)
  const end = new Date(start.getTime() + durationMin * 60_000)
  return {
    examId,
    title,
    status: 'idle',
    startAt: start.toISOString(),
    endAt: end.toISOString(),
    paperFile,
    rosterFile,
    batchDir,
    publishedAt: null,
    startedAt: null,
    endedAt: null,
  }
}

/** 写文本文件（给"导出"这种按钮用）*/
export async function writeTextFile(path: string, text: string): Promise<void> {
  await ensureDir(dirname(path))
  await writeFile(path, text, 'utf8')
}

// ── 新场次自动建目录 ────────────────────────────────────
//
// **老师不该理解"数据目录"这个概念**：新场次时程序自己挑一个，
// 只有"接上/切换一场已经存在的考试"才需要人去选。

/** 场次目录名：`<examId>-<yyyyMMdd-HHmm>`，一眼能看出是哪场 */
export function sessionDirName(examId: string, at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp =
    `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}` +
    `-${pad(at.getHours())}${pad(at.getMinutes())}`
  return `${examId}-${stamp}`
}

/**
 * 在根目录下建一个本场的新目录，返回它的绝对路径。
 *
 * 重名（同一分钟按两次）就加 `-2`、`-3`——**绝不覆盖已有目录**：
 * 那个目录里可能有上一场的账本。
 */
export async function createSessionDir(baseDir: string, examId: string, at: Date): Promise<string> {
  const base = sessionDirName(examId, at)
  for (let i = 1; i < 100; i += 1) {
    const name = i === 1 ? base : `${base}-${i}`
    const dir = join(baseDir, name)
    if (!existsSync(dir)) {
      await ensureDir(dir)
      return dir
    }
  }
  throw new Error(`建不出新目录：${join(baseDir, base)} 已经有一堆同名的了`)
}
