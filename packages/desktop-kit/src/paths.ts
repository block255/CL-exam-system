/**
 * 壳的目录：先建出来，建不出来就退到临时目录。
 *
 * 一条实测来的教训：**`userData` 目录必须在我们手里先建出来**。
 * 目录不存在时 Chromium 连 profile 都建不出来，表现是"双击没反应、任务管理器里也没有进程"
 * （2026-11-15 在客户端壳上踩过）。而建不出来时**不能抛**——那会弹 Electron 的
 * "JavaScript error" 红框，界面上一个有用的字都没有。
 */
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** 建目录；成功与否都不抛（调用方按返回值决定退路）*/
export function ensureDir(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true })
    return true
  } catch {
    return false
  }
}

export interface HomeDirOptions {
  /** 目录名，例如 `hust-exam-client` */
  name: string
  /** 显式覆盖（环境变量），受限环境测试时把目录挪进来用 */
  explicit?: string
}

/**
 * 壳自己的目录（放 `logs\`、`window.json`、Chromium profile）。
 *
 * 顺序：显式指定 → `%LOCALAPPDATA%\<name>` → `%TEMP%\<name>`。
 * **正式机器上放 LOCALAPPDATA**：机房若开漫游配置，`%APPDATA%` 会被同步到服务器，
 * 几百 MB 的 Chromium profile 同步起来就是"登录卡死"。
 */
export function resolveHomeDir(options: HomeDirOptions): string {
  const localAppData = process.env.LOCALAPPDATA ?? ''
  const preferred = options.explicit !== undefined && options.explicit !== ''
    ? options.explicit
    : join(localAppData === '' ? tmpdir() : localAppData, options.name)

  if (ensureDir(preferred)) return preferred

  const scratch = join(tmpdir(), options.name)
  return ensureDir(scratch) ? scratch : preferred
}

/** 日志目录（约定：壳的目录下 `logs\`）*/
export function logDirOf(homeDir: string): string {
  return join(homeDir, 'logs')
}
