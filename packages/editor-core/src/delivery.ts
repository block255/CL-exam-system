/**
 * 交付快照：两份产物必须配对（`产物与校验.md` §4）。
 *
 * 上次导出记在草稿的 `delivery` 里；再导**其中一份**时拿这次的快照去比：
 * 不一致就拦住，只给「两份一起重导」——否则会产出"答案配不上试卷"的交付物。
 */
import type { Delivery } from './types.ts'

export interface DeliverySnapshot {
  paperSha256: string
  answerSha256: string
}

/**
 * 这次导出的快照和上次交付的是不是同一份。
 *
 * - 没有记录（第一次导、老草稿）→ `true`（正常放行）
 * - 任一哈希不同 → `false`（拦住）
 */
export function isSameDelivery(record: Delivery | undefined, next: DeliverySnapshot): boolean {
  if (record === undefined) return true
  return record.paperSha256 === next.paperSha256 && record.answerSha256 === next.answerSha256
}
