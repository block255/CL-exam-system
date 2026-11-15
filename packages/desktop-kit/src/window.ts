/**
 * 窗口：安全基线 + 位置记忆 + 显示时机。
 *
 * 三件事分开写是为了让"哪一条是安全、哪一条是体验"看得清楚——
 * 混在一坨里最容易在改体验的时候顺手把安全改坏。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { BrowserWindow, WebPreferences } from 'electron'

/**
 * 窗口安全基线：三个壳一律这个样子。
 *
 * `sandbox: true` 与 `contextIsolation: true` 不能为了图省事关掉——
 * 关了之后页面里的任何一段脚本都能直接调 Node。
 */
export function secureWebPreferences(extra: WebPreferences = {}): WebPreferences {
  return {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    ...extra,
  }
}

export interface WindowState {
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
}

export const DEFAULT_WINDOW_STATE: WindowState = { width: 1440, height: 900, maximized: false }

/** 读窗口状态。文件没了/写坏了都用默认值——记不住窗口位置不算故障。 */
export function loadWindowState(file: string, fallback: WindowState = DEFAULT_WINDOW_STATE): WindowState {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<WindowState>
    const width = Math.max(1024, Number(raw.width) || fallback.width)
    const height = Math.max(640, Number(raw.height) || fallback.height)
    // 显示器换过之后旧坐标可能落在屏幕外，给一个粗筛
    const x = typeof raw.x === 'number' && raw.x > -3000 ? raw.x : undefined
    const y = typeof raw.y === 'number' && raw.y > -3000 ? raw.y : undefined
    return { x, y, width, height, maximized: raw.maximized === true }
  } catch {
    return fallback
  }
}

/** 关窗前存一次（存的是"还原后"的尺寸，不是最大化后的）*/
export function saveWindowState(file: string, win: BrowserWindow): void {
  if (win.isDestroyed()) return
  try {
    mkdirSync(dirname(file), { recursive: true })
    const bounds = win.getNormalBounds()
    writeFileSync(file, JSON.stringify({ ...bounds, maximized: win.isMaximized() }), 'utf8')
  } catch {
    /* 记不住窗口位置不算故障 */
  }
}

/**
 * `ready-to-show` 里干的事：先还原、再显示、最后最大化。
 *
 * `restore()` 不能省：从最小化的上下文（最小化的终端、计划任务、另一个窗口）启动时，
 * 窗口会**继承最小化**，看着就像"点了没反应"；而最小化窗口还会被 Chromium 节流定时器
 * ——考试中界面停走是功能问题，不只是体验问题。
 */
export function applyWindowState(win: BrowserWindow, state: WindowState): void {
  if (win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  if (state.maximized) win.maximize()

  // 补一次**延迟还原**（2026-11-15 实测需要）：
  // 从一个没有交互桌面的上下文启动（脚本、计划任务、另一个进程的 STARTUPINFO）时，
  // 窗口在 `show()` 之后会被系统按**继承来的 show 状态**再次最小化，
  // 上面那一次 restore 就白做了。120 ms 后再检查一次，把它摆回来。
  setTimeout(() => {
    if (win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }, 120)
}
