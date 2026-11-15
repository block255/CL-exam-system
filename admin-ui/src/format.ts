/** 时间与人话的小工具（场次页与监考页共用）*/

const pad = (n: number): string => String(n).padStart(2, '0')

/** `19:50` */
export function clockOf(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return '--:--'
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** `19:50:00` */
export function secondClockOf(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return '--:--'
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** `datetime-local` 要的 `YYYY-MM-DDTHH:mm` */
export function toLocalInput(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return ''
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 秒数 → `mm:ss`（超过一小时给 `h:mm:ss`）*/
export function formatRemaining(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`
}

/** 距离某个时刻还有多少秒（已过 = 0）*/
export function secondsLeft(iso: string, nowMs: number = Date.now()): number {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return 0
  return Math.max(0, Math.floor((ms - nowMs) / 1000))
}

/**
 * 心跳列的"几秒前"。
 *
 * **本机算**，不靠服务端推：页面每秒重渲染一次，数字自己走（`服务端/架构.md` §8.2）。
 */
export function secondsAgo(iso: string | null, nowMs: number = Date.now()): number | null {
  if (iso === null) return null
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return null
  return Math.max(0, Math.floor((nowMs - ms) / 1000))
}
