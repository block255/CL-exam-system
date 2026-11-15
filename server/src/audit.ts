/**
 * 审计：**只记时间线，不记人**（`服务端/管理端.md` §7）。
 *
 * 系统里没有"老师"这个身份，所以记的是"什么时候发生了什么"，
 * 价值是对时序、证明"确实按过"，不是追责。
 *
 * 写 `<dataRoot>/audit.jsonl`，一行一条，追加。**写失败不让动作失败**——
 * 审计是旁证，不能因为它把收卷搅黄了。
 */
import { appendFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { auditPath, type ServerConfig } from './config.ts'

export interface AuditEvent {
  at: string
  event: string
  detail?: string
}

/** 记一条。**不抛**：失败只在控制台留一行。 */
export async function appendAudit(config: ServerConfig, event: string, detail?: string): Promise<void> {
  const line: AuditEvent = { at: new Date().toISOString(), event, ...(detail === undefined ? {} : { detail }) }
  try {
    const path = auditPath(config)
    await mkdir(dirname(path), { recursive: true })
    await appendFile(path, `${JSON.stringify(line)}\n`, 'utf8')
  } catch (err) {
    console.error('[server] 审计写不进去：', (err as Error).message)
  }
}
