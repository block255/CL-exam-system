/**
 * 引擎退出前必须收掉的子进程。
 *
 * 为什么需要：学生程序与 gdb 在容器里，容器 Job 开了 `KILL_ON_JOB_CLOSE`，宿主一退它们跟着没，
 * 但 **clangd 与 debugpy 故意不进程器**（见 `共享/沙箱.md`）。引擎进程一死，它们就成孤儿——
 * 没人收、也没人知道。
 *
 * 只能在 `process.on('exit')` 里同步做（那里没有 await），所以发的是同步 `taskkill`。
 */
import { spawnSync, type ChildProcess } from 'node:child_process'

const tracked = new Set<ChildProcess>()

/** 登记一个引擎起的子进程；它自己退出后自动移出 */
export function trackChild(child: ChildProcess): void {
  tracked.add(child)
  child.once('exit', () => tracked.delete(child))
}

/** 同步强杀所有登记在案的子进程（退出钩子专用，不等待） */
export function killTrackedChildren(): void {
  for (const child of tracked) {
    if (child.exitCode !== null || child.signalCode !== null) continue
    const pid = child.pid
    if (pid === undefined) continue
    try {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } catch {
      try {
        child.kill()
      } catch {
        /* 已经死了 */
      }
    }
  }
  tracked.clear()
}

/** 测试用：当前登记数量 */
export function trackedCount(): number {
  return tracked.size
}
