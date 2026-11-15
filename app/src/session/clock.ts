/**
 * 校时（NTP-lite）与剩余时间。
 *
 * 规则见 notes/design/契约/通信协议.md §9：
 *  - 采 5 次，取 rtt 最小的那一次（抖动样本会污染平均）
 *  - 用**单调时钟**算流逝，学生改系统时间不影响
 *  - 剩余时间靠 `endAt - now` 算，**绝不"每秒减一"**（会累积漂移）
 */

/** 一次校时采样 */
export interface TimeSample {
  /** 发请求时的本地时刻（Date.now） */
  t0: number
  /** 服务端盖的时刻（解析后的毫秒） */
  serverMs: number
  /** 往返耗时（毫秒） */
  rttMs: number
}

/**
 * 由一次采样算出偏移：服务端时刻 = 本地时刻 + offset。
 *
 * 假设去程与回程耗时相同，所以服务端盖章的时刻对应本地 `t0 + rtt/2`。
 */
export function offsetOf(sample: TimeSample): number {
  return sample.serverMs - (sample.t0 + sample.rttMs / 2)
}

/** 多次采样取 rtt 最小的那一次；空数组返回 null */
export function bestSample(samples: readonly TimeSample[]): TimeSample | null {
  let best: TimeSample | null = null
  for (const s of samples) {
    if (best === null || s.rttMs < best.rttMs) best = s
  }
  return best
}

/** 当前的服务端时刻（毫秒） */
export function serverNow(offsetMs: number, nowMs: number = Date.now()): number {
  return nowMs + offsetMs
}

/** 距离 endAt 还剩多少秒；已过则 0，不会负数 */
export function remainingSec(endAt: string, offsetMs: number, nowMs: number = Date.now()): number {
  const endMs = Date.parse(endAt)
  if (Number.isNaN(endMs)) return 0
  return Math.max(0, Math.floor((endMs - serverNow(offsetMs, nowMs)) / 1000))
}

/** 到了开考时刻没有 */
export function isStarted(startAt: string, offsetMs: number, nowMs: number = Date.now()): boolean {
  const startMs = Date.parse(startAt)
  if (Number.isNaN(startMs)) return true
  return serverNow(offsetMs, nowMs) >= startMs
}

/** 秒数格式化成 mm:s（超过一小时给 h:mm:ss） */
export function formatRemaining(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`
}

/**
 * 钟点格式（`19:47:12`）。
 *
 * 首页的"连上时刻"与结束页的"考试时段"都用它——**显示的是本地钟点**，
 * 而机房里的机器时间本来就该被校时过，所以不比服务端时刻差。
 */
export function clockTime(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return '--:--'
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
