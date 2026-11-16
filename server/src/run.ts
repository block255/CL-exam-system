/**
 * 场次：`run.json` 的读写与状态机。
 *
 * **一个数据根 = 一场考试**（ADR-033）：`run.json` 就在数据根里，和试卷 / 名单 /
 * token / 提交 / 批次包放一起。
 *
 * **写入者只有一个**：起服务之前由管理端壳写初始值（`status: idle`），
 * 起服务之后全部经 `/admin/*` 由这里改（见 `服务端/管理端.md` §6.1）。
 * 服务端自己还会**按时间推进**两处：到 `startAt` 转 `running`、到 `endAt` 转 `ended`
 * ——那是"算出来的"，不是谁按了按钮，但一样要落盘（否则重启后状态会退回 ready）。
 */
import type { CollectionStatus, RunConfig, RunStatus } from '@hust-exam/shared'
import { readTextFile, writeFileAtomic } from './file.ts'
import { runPath, safeRelative, type ServerConfig } from './config.ts'

const STATUSES: readonly RunStatus[] = ['idle', 'ready', 'running', 'ended']

export function isRunStatus(value: unknown): value is RunStatus {
  return typeof value === 'string' && (STATUSES as readonly string[]).includes(value)
}

function fail(message: string): never {
  throw new Error(`run.json 不合法：${message}`)
}

function parseTime(value: unknown, field: string): number {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text === '') fail(`${field} 是空的`)
  const ms = Date.parse(text)
  if (Number.isNaN(ms)) fail(`${field} 解析不了：${String(value)}`)
  return ms
}

/**
 * 读 `run.json` 并校验。
 *
 * 启动时缺这个文件是**正常情况**（管理端还没按「准备开始考试」），
 * 所以调用方要自己接住这个错，把话说成人话。
 */
export async function loadRun(config: ServerConfig): Promise<RunConfig> {
  const path = runPath(config)
  let text: string
  try {
    text = await readTextFile(path)
  } catch {
    throw new Error(
      `找不到场次文件：${path}\n` +
        `（正常情况由管理端在「准备开始考试」时生成；手动起服务要先写一份）`,
    )
  }

  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    fail(`不是合法 JSON（${(err as Error).message}）`)
  }

  const item = raw as Partial<RunConfig>
  const examId = String(item.examId ?? '').trim()
  if (examId === '') fail('examId 是空的')
  if (!/^[A-Za-z0-9_-]+$/.test(examId)) fail(`examId 只能含字母数字下划线连字符：${examId}`)

  if (!isRunStatus(item.status)) fail(`status 只能是 ${STATUSES.join(' / ')}，实际是 ${String(item.status)}`)

  const startMs = parseTime(item.startAt, 'startAt')
  const endMs = parseTime(item.endAt, 'endAt')
  if (endMs <= startMs) fail('endAt 必须晚于 startAt')

  const paperFile = safeRelative(String(item.paperFile ?? `${examId}-paper.json`))
  const rosterFile = safeRelative(String(item.rosterFile ?? 'students.json'))

  return {
    examId,
    // 可选字段：**这里每加一个都要补一行**，否则 loadRun 会把它读丢
    ...(typeof item.title === 'string' && item.title.trim() !== '' ? { title: item.title.trim() } : {}),
    ...(typeof item.batchDir === 'string' && item.batchDir.trim() !== '' ? { batchDir: item.batchDir.trim() } : {}),
    status: item.status,
    startAt: new Date(startMs).toISOString(),
    endAt: new Date(endMs).toISOString(),
    paperFile,
    rosterFile,
    publishedAt: typeof item.publishedAt === 'string' ? item.publishedAt : null,
    startedAt: typeof item.startedAt === 'string' ? item.startedAt : null,
    endedAt: typeof item.endedAt === 'string' ? item.endedAt : null,
  }
}

export async function saveRun(config: ServerConfig, run: RunConfig): Promise<void> {
  await writeFileAtomic(runPath(config), `${JSON.stringify(run, null, 2)}\n`)
}

export function startMsOf(run: RunConfig): number {
  return Date.parse(run.startAt)
}

export function endMsOf(run: RunConfig): number {
  return Date.parse(run.endAt)
}

/** 考试时长（分钟）——派生值，不单独存（§3.1）*/
export function durationMinOf(run: RunConfig): number {
  return Math.round((endMsOf(run) - startMsOf(run)) / 60_000)
}

/**
 * 按时间推进状态。
 *
 * **只做两件"时间到了自然发生"的事**：`ready → running`、`running → ended`。
 * 强制开始 / 强制收卷是另一条路（`/admin/*` 显式改），不走这里。
 *
 * 没变化时**返回同一个对象**，调用方据此判断要不要落盘。
 */
export function advanceByClock(run: RunConfig, now: Date): RunConfig {
  const nowMs = now.getTime()
  const iso = now.toISOString()

  if (run.status === 'ready') {
    if (nowMs >= endMsOf(run)) {
      // 还没发布时时间就全过了（服务起太晚）：直接结束，别卡在 running
      return { ...run, status: 'ended', startedAt: run.startedAt ?? run.startAt, endedAt: iso }
    }
    if (nowMs >= startMsOf(run)) {
      return { ...run, status: 'running', startedAt: run.startAt }
    }
    return run
  }

  if (run.status === 'running' && nowMs > endMsOf(run)) {
    return { ...run, status: 'ended', endedAt: iso }
  }

  return run
}

// ── 显式转移（`/admin/*` 用）──────────────────────────────
//
// 全部**只接受合法前置状态**：已经开始考试还想换卷/重新发布，一律拒绝
// （界面上是灰按钮，这里是最后一道闸）。
//
// 守卫**逐行对着 `管理端界面.md` §6「状态 × 元素可用性」那张表**写，
// 别按"相邻状态顺手放行"来推：`server/test/transitions.test.ts` 就是那张表。

export function canPublish(run: RunConfig): boolean {
  return run.status === 'idle' || run.status === 'ready'
}

export function markedPublished(run: RunConfig, now: Date): RunConfig {
  return { ...run, status: 'ready', publishedAt: now.toISOString() }
}

/** 强制开始：只有已发布、还没开考时能用（running 再调会把 `startAt` 改成此刻）*/
export function canForceStart(run: RunConfig): boolean {
  return run.status === 'ready'
}

/** 强制开始**只改 `startAt`**（= 此刻），`endAt` 不动（§3.1）*/
export function markedStarted(run: RunConfig, now: Date): RunConfig {
  const iso = now.toISOString()
  return { ...run, status: 'running', startAt: iso, startedAt: iso }
}

/** 强制收卷：只有开考之后才能用（ready 时收卷等于把没考过的场次标成 ended）*/
export function canForceSubmit(run: RunConfig): boolean {
  return run.status === 'running'
}

export function markedEnded(run: RunConfig, now: Date): RunConfig {
  return { ...run, status: 'ended', endedAt: now.toISOString() }
}

/**
 * 收卷完成判定（`管理端.md` §6.7）。
 *
 * **`未交人数 === 0` 不能当判据**：缺考的人永远不会交，按那个判按钮会永远灰着。
 * 所以看三件事：已经 `ended`、离真正结束满一个迟到余量（默认 60 秒 = 错峰 30 + 30）、
 * **没有"考试中且心跳在线"的人**（还有人在答题页，或者正在重试交卷）。
 */
export function collectionOf(
  run: RunConfig,
  rows: readonly { phase: string; online: boolean }[],
  now: Date,
  graceSec: number,
): CollectionStatus {
  const onlineInExam = rows.filter((row) => row.phase === 'in-exam' && row.online).length
  if (run.status !== 'ended') return { done: false, readyInSec: null, onlineInExam }

  // 正常到点是 endAt；强制收卷提前结束时 endedAt 才是真的结束时刻
  const endMs = Math.min(Date.parse(run.endAt), run.endedAt === null ? Number.POSITIVE_INFINITY : Date.parse(run.endedAt))
  const readyInSec = Math.max(0, Math.ceil((endMs + graceSec * 1000 - now.getTime()) / 1000))
  return { done: readyInSec === 0 && onlineInExam === 0, readyInSec, onlineInExam }
}

/** 撤销发布：只有已发布、还没开考时能用（running 撤销会吊销全部 token，学生被踢）*/
export function canUnpublish(run: RunConfig): boolean {
  return run.status === 'ready'
}

/**
 * 撤销发布：退回 `idle`。
 *
 * `startAt`/`endAt` 留着（老师可能马上再按一次「准备开始考试」，时间不用重填），
 * `publishedAt` / `startedAt` / `endedAt` 清掉——它们描述的是"已经发生过的发布"。
 */
export function markedUnpublished(run: RunConfig): RunConfig {
  return { ...run, status: 'idle', publishedAt: null, startedAt: null, endedAt: null }
}
