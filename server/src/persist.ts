/**
 * 单文件"合并写"：**内存是真相，落盘只有一个写者**。
 *
 * 为什么需要：每个请求各自把整份状态写一遍盘，会出两种坏事——
 *
 * 1. 固定 `.tmp` 名 → 并发 rename 互相踩（2026-11-16 实测：8 个并发登录挂 6 个，
 *    报 `ENOENT: rename tokens.json.tmp`）；
 * 2. 写完成顺序不定 → **旧快照盖掉新快照**（同一场实测 `tokens.json` 最后只剩 0 条，
 *    已登录的人的 token 全丢）。
 *
 * 这里保证三件事：
 * - 同一路径**同时只有一次写在跑**；
 * - 写的一定是"排到这一刻的最新内容"（后来者覆盖前者——这些快照都是整份状态，
 *   新的必然包含旧的改动，所以合并是安全的）；
 * - `await` 返回时，**盘上已经是"你改完之后"的状态**。
 *
 * 顺带把 300 次整表写盘压成几次。
 */
import { writeFileAtomic } from './file.ts'

interface Waiter {
  resolve: () => void
  reject: (err: unknown) => void
}

interface Slot {
  /** 下一次要写的内容 */
  text: string
  /** 等"包含我这份内容的那次写"完成的人 */
  waiters: Waiter[]
  running: boolean
}

const slots = new Map<string, Slot>()

/**
 * 排队写一个文件。
 *
 * 调用方改完内存后 `await writeSoon(...)`，返回即代表盘上已经是改完之后的状态
 * （可能是"最后那次写"顺带把我这份也带上了）。
 */
export function writeSoon(path: string, text: string): Promise<void> {
  let slot = slots.get(path)
  if (slot === undefined) {
    slot = { text, waiters: [], running: false }
    slots.set(path, slot)
  }
  slot.text = text
  const done = new Promise<void>((resolve, reject) => {
    slot!.waiters.push({ resolve, reject })
  })
  void pump(path, slot)
  return done
}

async function pump(path: string, slot: Slot): Promise<void> {
  if (slot.running) return
  slot.running = true
  try {
    while (slot.waiters.length > 0) {
      const text = slot.text
      const round = slot.waiters.splice(0)
      try {
        await writeFileAtomic(path, text)
      } catch (err) {
        // 盘坏了就别把后来的人也挂死：这一批和排队中的全部拒掉，下一次写重新开始
        for (const w of round) w.reject(err)
        for (const w of slot.waiters.splice(0)) w.reject(err)
        return
      }
      for (const w of round) w.resolve()
    }
  } finally {
    slot.running = false
  }
}
