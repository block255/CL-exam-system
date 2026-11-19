/**
 * 审计事件：**只记事实，不做判断**。
 *
 * 交卷时整份写进 `submission.events`（[`契约/提交格式.md`](../../../notes/design/契约/提交格式.md)）。
 * 目前会产生四类：`gate-locked`（通过一个门控段）、`policy-blocked`（拦截）、
 * `policy-suppress`（降级）、`run`（跑了一次测试）。
 * `focus-lost`（切屏）等 kiosk 那批再接。
 */
import type { AuditEvent, AuditEventType } from '@hust-exam/shared'

const events: AuditEvent[] = []

export function recordAudit(
  type: AuditEventType,
  extra?: { questionId?: string; mode?: 'preset' | 'custom'; action?: string },
): void {
  events.push({ t: new Date().toISOString(), type, ...extra })
}

/** 交卷包用：拷贝一份，调用方改不到内部数组 */
export function auditEvents(): AuditEvent[] {
  return events.map((item) => ({ ...item }))
}

export function clearAudit(): void {
  events.length = 0
}
