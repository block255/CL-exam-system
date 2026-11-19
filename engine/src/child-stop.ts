/**
 * 子进程收尾：给一段宽限期让它自己退，过了就强杀，**杀完还要再等**。
 *
 * 只"发信号"不算收完：Windows 上 `child.kill()` / `taskkill` 都是另起进程去杀，
 * 返回时目标可能还活着；上层紧接着删工作区就会撞 EBUSY。
 */
import { spawn, type ChildProcess } from 'node:child_process'

/** 连子孙一起杀掉（Windows 上 `child.kill()` 只结束直接进程） */
export function killTree(child: ChildProcess): void {
  const pid = child.pid
  if (pid === undefined) return
  if (process.platform !== 'win32') {
    child.kill('SIGKILL')
    return
  }
  try {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  } catch {
    child.kill()
  }
}

/** 等 `exit` 事件，到点返回 false（不留监听器） */
export function waitExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    let done = false
    const finish = (exited: boolean): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      child.removeListener('exit', onExit)
      resolve(exited)
    }
    const onExit = (): void => finish(true)
    const timer = setTimeout(() => finish(false), timeoutMs)
    child.once('exit', onExit)
  })
}

export interface StopOptions {
  /** 我们已经发过 shutdown/exit，先给它这么久自己退 */
  graceMs: number
  /** 强杀之后再给这么久让它结束 */
  waitMs: number
}

/** @returns 是否确实结束了 */
export async function stopChild(child: ChildProcess, opts: StopOptions): Promise<boolean> {
  if (await waitExit(child, opts.graceMs)) return true
  killTree(child)
  return waitExit(child, opts.waitMs)
}
