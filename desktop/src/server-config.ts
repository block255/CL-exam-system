/**
 * 学生机该连哪台考试服务（`契约/通信协议.md` §11）。
 *
 * **只在启动时读一次**：改 `client.json` 要重启客户端。
 * 优先级：环境变量（运维）→ 安装目录 → 数据目录。
 * 安装目录在前，是因为机房同传克隆的是安装分区，`%LOCALAPPDATA%` 可能被还原掉。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeServerUrl, parseClientConfig } from '@hust-exam/shared'
import type { AppPaths } from './paths.ts'

export type ConfigSource = 'env' | 'install' | 'data' | 'none'

export interface ResolvedServerConfig {
  /** 规范化后的地址；`''` = 没配（只靠发现）*/
  url: string
  /** 给人看的名字；界面不显示，排障日志用 */
  name: string
  source: ConfigSource
  /** 实际读到的那份文件（`env` / `none` 时为 null）*/
  path: string | null
}

export function readServerConfig(paths: AppPaths, env: NodeJS.ProcessEnv = process.env): ResolvedServerConfig {
  const fromEnv = env.HUST_EXAM_SERVER_URL
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') {
    const url = normalizeServerUrl(fromEnv)
    if (url !== null) return { url, name: '', source: 'env', path: null }
  }

  for (const [source, dir] of [
    ['install', paths.installDir],
    ['data', paths.dataRoot],
  ] as const) {
    const path = join(dir, 'client.json')
    let text: string
    try {
      text = readFileSync(path, 'utf8')
    } catch {
      continue
    }
    const parsed = parseClientConfig(text)
    if (parsed !== null) return { ...parsed, source, path }
  }

  return { url: '', name: '', source: 'none', path: null }
}
