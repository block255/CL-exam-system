/**
 * 单实例锁。
 *
 * 三个壳都要这个：再双击一次不该开出第二个窗口（第二个后端会 EADDRINUSE 崩一脸），
 * 而应该把已开的那个提到前面。
 */
import { app, type BrowserWindow } from 'electron'

export interface SingleInstanceOptions {
  /** 第二实例启动时调用（通常是把窗口提到前面）*/
  onSecond?: () => void
  /** 给日志用：本次是第二实例就直接退出了 */
  log?: (line: string) => void
}

/**
 * 取单实例锁。
 *
 * @returns `true` = 本次是第一个实例，可以继续启动；
 *          `false` = 已经有实例在跑，**调用方必须立刻 `app.quit()`**
 */
export function takeSingleInstance(options: SingleInstanceOptions = {}): boolean {
  const got = app.requestSingleInstanceLock()
  if (!got) {
    options.log?.('已有实例在跑，本次直接退出')
    return false
  }
  app.on('second-instance', () => options.onSecond?.())
  return true
}

/**
 * 把窗口提到前面。
 *
 * `restore()` 不能省：从最小化状态被唤起时，只 `focus()` 是没用的——
 * 窗口还是在任务栏里缩着，用户会以为"点了没反应"。
 */
export function focusWindow(win: BrowserWindow | null): void {
  if (win === null || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.focus()
}
