/**
 * token：签发、校验、落盘。
 *
 * **必须落盘**：考试中途重启服务端不能让全班重新登录——学生正在敲的代码可能来不及保存。
 * token 不设过期（考试只有几个小时），服务端重启后从 `tokens.json` 原样恢复。
 */
import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { readTextFile } from './file.ts'
import { tokensPath, type ServerConfig } from './config.ts'

export interface TokenRecord {
  studentId: string
  issuedAt: string
}

export interface TokenStore {
  /** token → 记录 */
  tokens: Map<string, TokenRecord>
  /** 学号 → 它的全部 token（允许换机器重登，旧的不作废）*/
  byStudent: Map<string, string[]>
}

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

export async function saveTokens(config: ServerConfig, store: TokenStore): Promise<void> {
  const plain: Record<string, TokenRecord> = {}
  for (const [token, record] of store.tokens) plain[token] = record
  await writeFile(tokensPath(config), JSON.stringify(plain, null, 2), 'utf8')
}

/** 从 `Authorization: Bearer xxx` 里取 token */
export function bearerOf(header: string | undefined): string | null {
  if (header === undefined) return null
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  return match?.[1] ?? null
}
