/**
 * 壳的配置文件。
 *
 * 每个壳的打包脚本都在 `app\` 目录旁边写一份 `config.json`（仓库根、端口、数据根……），
 * 字段各壳自己定；这里只负责"从哪读、读不到怎么办"。
 */
import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 开发期（没打包）还是打包后。壳里判路径基本都要问这一句。 */
export function isDev(): boolean {
  return !app.isPackaged
}

/** 配置文件绝对路径：`<app 目录>\config.json` */
export function configPath(): string {
  return join(app.getAppPath(), 'config.json')
}

/**
 * 读配置。读不到/写坏了返回 `null`——**不要抛**：
 * 那种情况要弹一个说人话的框（"缺 config.json，先跑一次打包脚本"），
 * 而不是甩一句 `JavaScript error` 给老师看。
 */
export function readConfig<T>(): T | null {
  try {
    return JSON.parse(readFileSync(configPath(), 'utf8')) as T
  } catch {
    return null
  }
}
