/**
 * 名单状态：谁登录了、谁进了答题页、谁在线、在哪台机器上。
 *
 * **除了"交卷了没"，其余全在内存**：心跳 10 秒一次，服务重启后十几秒就补回来，
 * 没必要落盘。而"谁交了卷"是磁盘上的权威（`receipt.json`），启动时扫一遍装进来、
 * 收卷时再更新——**监考页每秒刷一次，绝不能每秒去读 50 个文件**。
 *
 * 这份东西的唯一消费者是管理端监考页（`服务端/管理端.md` §5）。
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AdminCounts, AdminStudentRow, StudentPhase } from '@hust-exam/shared'
import { submissionDirOf, type ServerConfig } from './config.ts'
import type { RosterEntry } from './roster.ts'
import { firstLiveLoginOf, hasLiveToken, type TokenStore } from './auth.ts'

/** 心跳在这个窗口内算"在线"（§4.2）*/
export const ONLINE_MS = 30_000

interface Row {
  machineName: string | null
  /** 最后一次心跳 */
  lastSeenAt: string | null
  /** 第一次进答题页 */
  enteredAt: string | null
  /** 回执里的 receivedAt */
  submittedAt: string | null
  late: boolean | null
  /** 最后一次心跳说自己在交卷（锁了 UI，含错峰等待与重试）*/
  submitting: boolean
}

function emptyRow(): Row {
  return { machineName: null, lastSeenAt: null, enteredAt: null, submittedAt: null, late: null, submitting: false }
}

export class Presence {
  private readonly rows = new Map<string, Row>()

  private rowOf(studentId: string): Row {
    let row = this.rows.get(studentId)
    if (row === undefined) {
      row = emptyRow()
      this.rows.set(studentId, row)
    }
    return row
  }

  /** 登录时带一次机器名 */
  noteLogin(studentId: string, machineName: string | null): void {
    if (machineName !== null && machineName !== '') this.rowOf(studentId).machineName = machineName
  }

  /**
   * 心跳。
   *
   * `entered` 只在**第一次**为 true 时记时刻——监考页要的是"什么时候进的考试页"，
   * 不是"最后一次说自己在考试页"。
   *
   * `submitting` 跟着**最后一次**心跳走（它是活状态：重试完、进了成功页就不再报）。
   */
  noteHeartbeat(
    studentId: string,
    input: { entered?: boolean; machineName?: string; submitting?: boolean },
    at: Date,
  ): void {
    const row = this.rowOf(studentId)
    row.lastSeenAt = at.toISOString()
    if (input.machineName !== undefined && input.machineName !== '') row.machineName = input.machineName
    if (input.entered === true && row.enteredAt === null) row.enteredAt = at.toISOString()
    row.submitting = input.submitting === true
  }

  noteSubmitted(studentId: string, receivedAt: string, late: boolean): void {
    const row = this.rowOf(studentId)
    if (row.submittedAt === null) row.submittedAt = receivedAt
    row.late = late
    // 已经收下了，就不该再显示「交卷中」
    row.submitting = false
  }

  /**
   * 启动时把磁盘上的回执装进来。
   *
   * 服务重启后"谁交了卷"必须立刻是对的——这是账本，不能等有人来问才开始读。
   *
   * **按名单反查目录**，不扫目录：`receipt.json` 里**没有学号**（学号在目录名上，
   * 见 `契约/提交格式.md`），扫目录只能拿到被 `safeSegment` 处理过的名字。
   * 从名单出发算 `submissionDirOf` 才是精确的。
   */
  async fillFromDisk(config: ServerConfig, roster: Map<string, RosterEntry>): Promise<number> {
    let loaded = 0
    for (const entry of roster.values()) {
      try {
        const text = await readFile(join(submissionDirOf(config, entry.studentId), 'receipt.json'), 'utf8')
        const receipt = JSON.parse(text) as { receivedAt?: unknown; late?: unknown }
        if (typeof receipt.receivedAt !== 'string') continue
        this.noteSubmitted(entry.studentId, receipt.receivedAt, receipt.late === true)
        loaded += 1
      } catch {
        // 没交卷 / 只有 zip 没有回执的那种，交给 submit 的 recoverReceipts 去补
      }
    }
    return loaded
  }

  /** 监考页的整张表。状态由服务端算好，页面不再拼。 */
  snapshot(roster: Map<string, RosterEntry>, tokens: TokenStore, now: Date): AdminStudentRow[] {
    const rows: AdminStudentRow[] = []
    for (const entry of roster.values()) {
      const row = this.rows.get(entry.studentId) ?? emptyRow()
      const online = isOnline(row.lastSeenAt, now)
      const phase = phaseOf(row, hasLiveToken(tokens, entry.studentId), online)
      rows.push({
        studentId: entry.studentId,
        name: entry.name,
        phase,
        loginAt: firstLiveLoginOf(tokens, entry.studentId),
        machineName: row.machineName,
        lastSeenAt: row.lastSeenAt,
        enteredAt: row.enteredAt,
        submittedAt: row.submittedAt,
        late: row.late,
        online,
      })
    }
    rows.sort((a, b) => (a.studentId < b.studentId ? -1 : a.studentId > b.studentId ? 1 : 0))
    return rows
  }

  static counts(rows: readonly AdminStudentRow[]): AdminCounts {
    return {
      roster: rows.length,
      online: rows.filter((r) => r.online).length,
      submitted: rows.filter((r) => r.phase === 'submitted').length,
      notSubmitted: rows.filter((r) => r.phase !== 'submitted').length,
      late: rows.filter((r) => r.late === true).length,
    }
  }
}

/**
 * 状态推导（§5 那张表）：
 *
 * ```
 * 有回执                              → 已交卷
 * 无回执、最后一次心跳说在交卷、且在线   → 交卷中
 * 无回执、有 enteredAt                → 考试中
 * 无回执、无 enteredAt、有有效 token   → 未开考（登录了，停在待考页）
 * 都没有                              → 未登录
 * ```
 *
 * 「交卷中」**要求在线**：客户端崩了不会再发心跳，但内存里那个标记只能自己过期，
 * 不叠在线判断就会留下一个永远"交卷中"的幽灵。掉线之后就按"考试中 · 离线"显示，
 * 那才是实话。
 */
export function phaseOf(
  row: { enteredAt: string | null; submittedAt: string | null; submitting?: boolean },
  hasToken: boolean,
  online: boolean,
): StudentPhase {
  if (row.submittedAt !== null) return 'submitted'
  if (row.submitting === true && online) return 'submitting'
  if (row.enteredAt !== null) return 'in-exam'
  return hasToken ? 'not-started' : 'absent'
}

export function isOnline(lastSeenAt: string | null, now: Date): boolean {
  if (lastSeenAt === null) return false
  return now.getTime() - Date.parse(lastSeenAt) <= ONLINE_MS
}
