/**
 * 暂停兜底定时器。
 *
 * `stop()` 先给 worker 发 cancel，让它自己收掉正在跑的学生程序；只有超过
 * 5 秒还没退出（或 cancel 没送到）才强杀。这个定时器必须**只对发起暂停时的
 * 那个 worker** 生效：暂停后 5 秒内点「继续」会起新 worker，旧定时器到点
 * 不能把新 worker 杀掉。
 *
 * 判据用 `current()` 而不是只看 worker 变量是否非空——旧 worker 退出后
 * `worker` 会先变 null、再被新 worker 填上，只看非空正好会误杀新 worker。
 */
export interface PauseFallback {
  /** 给 `target` 挂一次兜底；重复 arm 会替换上一次的定时器。 */
  arm(target: object, onTimeout: () => void): void
  /** 取消当前兜底（worker 正常退出 / 开始新 worker 时调）。 */
  clear(): void
}

export function createPauseFallback(
  current: () => object | null,
  delayMs = 5000,
): PauseFallback {
  let timer: ReturnType<typeof setTimeout> | null = null
  let target: object | null = null

  return {
    arm(next: object, onTimeout: () => void): void {
      if (timer !== null) clearTimeout(timer)
      target = next
      timer = setTimeout(() => {
        timer = null
        const expected = target
        target = null
        if (expected === null || expected !== current()) return
        onTimeout()
      }, delayMs)
      timer.unref()
    },

    clear(): void {
      if (timer !== null) clearTimeout(timer)
      timer = null
      target = null
    },
  }
}
