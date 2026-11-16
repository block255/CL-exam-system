/**
 * token：签发、校验、**吊销**、落盘。
 *
 * **必须落盘**：考试中途重启服务端不能让全班重新登录——学生正在敲的代码可能来不及保存。
 * token 不设过期（考试只有几个小时），服务端重启后从 `tokens.json` 原样恢复。
 *
 * ## 吊销是"加标记"，不是"删键"
 *
 * 删掉键之后，服务端再也分不出"这个 token 是被老师踢了"还是"根本没见过"——
 * 前者要让客户端回登录页并说清原因（`契约/通信协议.md` §10.1），后者只能说 token 无效。
 * 所以记录里留 `revokedAt` + `revokedReason`。
 */
import { randomBytes } from 'node:crypto'
import { readTextFile } from './file.ts'
import { writeSoon } from './persist.ts'
import { tokensPath, type ServerConfig } from './config.ts'
import type { RevokedReason } from '@hust-exam/shared'

export interface TokenRecord {
  studentId: string
  issuedAt: string
  /** 吊销时刻；有它就算失效 */
  revokedAt?: string
  /** 吊销原因：客户端据此挑提示文案 */
  revokedReason?: RevokedReason
}

export interface TokenStore {
  /** token → 记录（**吊销的不删**，见文件头）*/
  tokens: Map<string, TokenRecord>
  /** 学号 → 它的全部 token（含已吊销的，方便踢人时一次扫）*/
  byStudent: Map<string, string[]>
}

/** 校验一个 token 的结果：要么能用，要么说清为什么不能用 */
export type VerifyResult =
  | { ok: true; record: TokenRecord }
  | { ok: false; code: 'unauth' | 'token-revoked'; reason?: RevokedReason }

export function issueToken(): string {
  return randomBytes(32).toString('hex')
}

export async function loadTokens(config: ServerConfig): Promise<TokenStore> {
  const store: TokenStore = { tokens: new Map(), byStudent: new Map() }
  try {
    const text = await readTextFile(tokensPath(config))
    const parsed = JSON.parse(text) as Record<string, TokenRecord>
    for (const [token, record] of Object.entries(parsed)) {
      if (typeof record?.studentId !== 'string') continue
      store.tokens.set(token, record)
      const list = store.byStudent.get(record.studentId) ?? []
      list.push(token)
      store.byStudent.set(record.studentId, list)
    }
  } catch {
    // 没有就空着；第一次登录会写出来
  }
  return store
}

/**
 * 落盘整份 token 表。
 *
 * **必须走 `writeSoon`**：登录是并发的，每个请求各自写一遍盘会互踩（固定 `.tmp` 名）
 * 而且旧快照可能盖掉新快照 —— 2026-11-16 用 8 个并发登录实测挂了 6 个。
 * 合并写之后，300 人同时登录也只写几次，且盘上永远是最新的。
 */
export async function saveTokens(config: ServerConfig, store: TokenStore): Promise<void> {
  const plain: Record<string, TokenRecord> = {}
  for (const [token, record] of store.tokens) plain[token] = record
  await writeSoon(tokensPath(config), `${JSON.stringify(plain, null, 2)}\n`)
}

/** 从 `Authorization: Bearer xxx` 里取 token */
export function bearerOf(header: string | undefined): string | null {
  if (header === undefined) return null
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  return match?.[1] ?? null
}

/** 校验 token。**吊销过的要跟"没见过"分开报**，否则客户端说不出原因。 */
export function verifyToken(store: TokenStore, token: string): VerifyResult {
  const record = store.tokens.get(token)
  if (record === undefined) return { ok: false, code: 'unauth' }
  if (record.revokedAt !== undefined) {
    return { ok: false, code: 'token-revoked', reason: record.revokedReason ?? 'kicked' }
  }
  return { ok: true, record }
}

/** 给一批 token 盖吊销章（已经是吊销状态的不重复盖）*/
function markRevoked(store: TokenStore, tokens: readonly string[], reason: RevokedReason, at: string): number {
  let count = 0
  for (const token of tokens) {
    const record = store.tokens.get(token)
    if (record === undefined || record.revokedAt !== undefined) continue
    record.revokedAt = at
    record.revokedReason = reason
    count += 1
  }
  return count
}

/** 踢某个学号（全部会话）。返回本次新吊销了几个。 */
export function revokeStudent(
  store: TokenStore,
  studentId: string,
  reason: RevokedReason,
  at: Date,
): number {
  const list = store.byStudent.get(studentId) ?? []
  return markRevoked(store, list, reason, at.toISOString())
}

/** 一次吊销全场（撤销发布 / 关面板）。 */
export function revokeAll(store: TokenStore, reason: RevokedReason, at: Date): number {
  return markRevoked(store, [...store.tokens.keys()], reason, at.toISOString())
}

/**
 * 新登录顶掉旧会话（§6.6）。
 *
 * 同一个学号在另一台机器登录时，**除新 token 以外的全部作废**。
 * 配套要求（客户端已实现）：心跳/交卷遇到 401 `token-revoked` 就回登录页，
 * 否则旧会话会一直"看起来还在"。
 */
export function revokeOthers(
  store: TokenStore,
  studentId: string,
  keepToken: string,
  reason: RevokedReason,
  at: Date,
): number {
  const list = (store.byStudent.get(studentId) ?? []).filter((token) => token !== keepToken)
  return markRevoked(store, list, reason, at.toISOString())
}

/** 登记一个新 token（不发盘，调用方负责 `saveTokens`）*/
export function addToken(store: TokenStore, token: string, studentId: string, at: Date): void {
  const record: TokenRecord = { studentId, issuedAt: at.toISOString() }
  store.tokens.set(token, record)
  const list = store.byStudent.get(studentId) ?? []
  list.push(token)
  store.byStudent.set(studentId, list)
}

/** 某学号是否有**仍然有效**的 token（管理端判断"登录了没"用）*/
export function hasLiveToken(store: TokenStore, studentId: string): boolean {
  for (const token of store.byStudent.get(studentId) ?? []) {
    const record = store.tokens.get(token)
    if (record !== undefined && record.revokedAt === undefined) return true
  }
  return false
}

/** 某学号最早一次**仍然有效**的登录时刻（"登录"那一列用）*/
export function firstLiveLoginOf(store: TokenStore, studentId: string): string | null {
  let best: string | null = null
  for (const token of store.byStudent.get(studentId) ?? []) {
    const record = store.tokens.get(token)
    if (record === undefined || record.revokedAt !== undefined) continue
    if (best === null || record.issuedAt < best) best = record.issuedAt
  }
  return best
}
