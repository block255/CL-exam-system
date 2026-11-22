/**
 * 壳的数据位置与配置。
 *
 * 交付形态 §4：试卷编辑器的数据在 **`<软件目录>\data`**（跟包走；不可写时回落
 * `%LOCALAPPDATA%`）。这里放三类东西：
 *
 * ```
 * data\
 * ├─ settings.json      上次打开 / 保存的目录
 * └─ window-state.json  窗口位置
 * ```
 *
 * Chromium 自己的 profile 不放这儿：它是缓存类的东西，放 `%LOCALAPPDATA%`
 * （也不能放 `%APPDATA%`——机房开漫游会同步几百 MB，客户端踩过）。
 */
import { app } from 'electron'
import { accessSync, constants, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface EditorSettings {
  /** 上次打开/保存文件的目录；下次对话框默认填它 */
  lastDir?: string
  /** 上次导出的目录；导出对话框默认填它 */
  exportDir?: string
}

export interface DataRoot {
  dir: string
  /** true = `<软件目录>\data` 写不进去，已回落到 %LOCALAPPDATA% */
  fallback: boolean
}

function localAppDataDir(): string {
  const base = process.env.LOCALAPPDATA ?? app.getPath('appData')
  return join(base, 'hust-exam-editor')
}

/** Chromium profile 目录（必须在 app ready 之前 `app.setPath('userData', …)`） */
export function chromiumProfileDir(): string {
  return join(localAppDataDir(), 'chromium')
}

export function resolveDataRoot(): DataRoot {
  const appDir = app.isPackaged ? dirname(app.getPath('exe')) : app.getAppPath()
  const preferred = join(appDir, 'data')
  try {
    mkdirSync(preferred, { recursive: true })
    accessSync(preferred, constants.W_OK)
    return { dir: preferred, fallback: false }
  } catch {
    const dir = join(localAppDataDir(), 'data')
    mkdirSync(dir, { recursive: true })
    return { dir, fallback: true }
  }
}

export function readSettings(dataRoot: string): EditorSettings {
  try {
    const raw = JSON.parse(readFileSync(join(dataRoot, 'settings.json'), 'utf8')) as Partial<EditorSettings>
    return {
      ...(typeof raw.lastDir === 'string' && raw.lastDir !== '' ? { lastDir: raw.lastDir } : {}),
      ...(typeof raw.exportDir === 'string' && raw.exportDir !== '' ? { exportDir: raw.exportDir } : {}),
    }
  } catch {
    return {}
  }
}

/** 写不进去不算故障：下次对话框回到默认目录而已 */
export function writeSettings(dataRoot: string, settings: EditorSettings): void {
  try {
    writeFileSync(join(dataRoot, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
  } catch {
    /* 记不住目录不影响使用 */
  }
}
