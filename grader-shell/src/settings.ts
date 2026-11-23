/**
 * 判题器的数据位置与配置。
 *
 * 交付形态 §4：`<软件目录>\data`（跟包走；不可写时回落 `%LOCALAPPDATA%`）。
 *
 * ```
 * data\
 * ├─ settings.json        上次选的文件 / 导出目录 / 最近打开
 * └─ <batchId>\           判题记录与进度（store.ts）
 * ```
 */
import { app } from 'electron'
import { accessSync, constants, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface RecentPair {
  batchPath: string
  answerPath: string
  title: string
  at: string
}

export interface GraderSettings {
  lastBatchDir?: string
  lastAnswerDir?: string
  exportDir?: string
  recent?: RecentPair[]
}

export interface DataRoot {
  dir: string
  fallback: boolean
}

function localAppDataDir(): string {
  const base = process.env.LOCALAPPDATA ?? app.getPath('appData')
  return join(base, 'hust-exam-grader')
}

/** Chromium profile 目录（必须在 app ready 之前 `app.setPath('userData', …)`）。
 *  开发/受限环境可用 `HUST_EXAM_GRADER_PROFILE` 指到可写目录（例如区外绿色目录）。 */
export function chromiumProfileDir(): string {
  const override = process.env.HUST_EXAM_GRADER_PROFILE
  if (override !== undefined && override.trim() !== '') return override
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

export function readSettings(dataRoot: string): GraderSettings {
  try {
    const raw = JSON.parse(readFileSync(join(dataRoot, 'settings.json'), 'utf8')) as Partial<GraderSettings>
    const recent = Array.isArray(raw.recent)
      ? raw.recent.filter(
          (item): item is RecentPair =>
            typeof item === 'object' &&
            item !== null &&
            typeof item.batchPath === 'string' &&
            typeof item.answerPath === 'string' &&
            typeof item.title === 'string' &&
            typeof item.at === 'string',
        )
      : []
    return {
      ...(typeof raw.lastBatchDir === 'string' && raw.lastBatchDir !== '' ? { lastBatchDir: raw.lastBatchDir } : {}),
      ...(typeof raw.lastAnswerDir === 'string' && raw.lastAnswerDir !== '' ? { lastAnswerDir: raw.lastAnswerDir } : {}),
      ...(typeof raw.exportDir === 'string' && raw.exportDir !== '' ? { exportDir: raw.exportDir } : {}),
      ...(recent.length > 0 ? { recent: recent.slice(0, 10) } : {}),
    }
  } catch {
    return {}
  }
}

/** 写不进去不算故障：下次对话框回到默认目录而已 */
export function writeSettings(dataRoot: string, settings: GraderSettings): void {
  try {
    writeFileSync(join(dataRoot, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
  } catch {
    /* 记不住目录不影响使用 */
  }
}
