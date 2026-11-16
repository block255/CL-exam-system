/**
 * 交卷并发的闸门（`服务端/架构.md` §5.1）。
 *
 * 为什么要有：交卷是**几十毫秒纯 I/O** 的活（一份 3 次 `fsync`）。
 * 一百个人同一秒发，不设闸就是把 300 个打开的文件、300 份缓冲一起塞给磁盘；
 * 更糟的是**吊着连接比拒绝更糟** —— 客户端超时 → 学生以为没交上 → 反复点，反而放大压力。
 *
 * 所以：同时最多处理 N 份，其余的**在队列里等**；队列也满了就直接拒绝（`429`），
 * 让客户端带着抖动退避重试。
 *
 * 注意：这里排队时**不读 body** —— 请求体还在客户端/内核缓冲里，
 * 等着我们的槽位。这样队满时拒绝的代价很小。
 */

export interface GateStats {
  active: number
  queued: number
  rejected: number
}

export interface Gate {
  /**
   * 拿一个槽位。返回释放函数。
   *
   * 队满时**同步 reject**（调用方回 `429`），不把连接继续吊着。
   */
  acquire(): Promise<() => void>
  stats(): GateStats
}

export class GateFull extends Error {
  constructor() {
    super('交卷队列已满')
    this.name = 'GateFull'
  }
}

export function createGate(maxActive: number, maxQueue: number): Gate {
  let active = 0
  let rejected = 0
  const waiting: Array<() => void> = []

  const release = (): void => {
    active -= 1
    const next = waiting.shift()
    if (next !== undefined) next()
  }

  return {
    acquire() {
      if (active < maxActive) {
        active += 1
        return Promise.resolve(release)
      }
      if (waiting.length >= maxQueue) {
        rejected += 1
        return Promise.reject(new GateFull())
      }
      // 排队：槽位腾出来时由 release() 直接交接，active 不减少
      return new Promise<() => void>((resolve) => {
        waiting.push(() => {
          active += 1
          resolve(release)
        })
      })
    },
    stats: () => ({ active, queued: waiting.length, rejected }),
  }
}
