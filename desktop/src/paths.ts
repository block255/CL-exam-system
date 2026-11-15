/**
 * 壳里所有路径的唯一出处。
 *
 * 两套形态差得远，别在别处再算一遍：
 *  - 开发：仓库里跑，引擎是 TS 源码、工具链在 `tools\`
 *  - 打包：绿色目录，资源在 `<exe>\resources\`，工具链在 `resources\tools`
 *
 * 打包后**不能**用 `import.meta.url` 之类推路径：那是给被打包代码用的，
 * 壳自己要知道"安装目录在哪"，只有 `process.resourcesPath` 说得准。
 */
import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/** 开发期仓库根：本文件被打包到 `desktop\dist\main.cjs`，往上两级就是仓库 */
const DEV_REPO = resolve(__dirname, '..', '..')

export interface AppPaths {
  dev: boolean
  /** 前端产物入口（`loadFile` 用） */
  webIndex: string
  /** 引擎入口（`.ts`，由 Electron 自带的 Node 跑） */
  engineEntry: string
  /** 第三方二进制根（语言包里的 `{tools}`） */
  toolsRoot: string
  /** 会话数据根（作答存档、编译产物） */
  dataRoot: string
  /** 日志目录 */
  logDir: string
  /** Chromium 用户目录（必须显式指定，别用 %APPDATA%） */
  userData: string
}

/** 建目录；成功与否都不抛（调用方按返回值决定退路） */
function ensureDir(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true })
    return true
  } catch {
    return false
  }
}

export function resolvePaths(): AppPaths {
  const dev = !app.isPackaged
  const localAppData = process.env.LOCALAPPDATA ?? app.getPath('appData')
  // 允许覆盖：受限环境（DSH 沙箱）不能写工作区外，测试时要能把两个目录挪进来
  const preferred = process.env.HUST_EXAM_CLIENT_HOME ?? join(localAppData, 'hust-exam-client')

  // 必须**先建出来**再交给 Chromium：目录不存在时它连 profile 都建不出来
  // （表现是"双击没反应、任务管理器里也没有进程"，实测 2026-11-15）。
  // 但建不出来时**不能抛**——那会弹出 Electron 的 "JavaScript error" 红框，
  // 界面上一个有用的字都没有。退到临时目录，至少能起来并写日志。
  const scratch = join(tmpdir(), 'hust-exam-client')
  const userData = ensureDir(preferred) ? preferred : ensureDir(scratch) ? scratch : preferred

  if (dev) {
    return {
      dev,
      webIndex: join(DEV_REPO, 'app', 'dist', 'index.html'),
      engineEntry: join(DEV_REPO, 'engine', 'src', 'index.ts'),
      toolsRoot: process.env.HUST_EXAM_TOOLS ?? join(DEV_REPO, 'tools'),
      // 沙箱里 gcc 的孙子进程只能写工作区 → 开发期数据落在项目 _cache 里（工程配置 §3.1）
      dataRoot: process.env.HUST_EXAM_DATA ?? join(DEV_REPO, '_cache', 'desktop-data'),
      logDir: join(userData, 'logs'),
      userData,
    }
  }

  const resources = process.resourcesPath
  return {
    dev,
    webIndex: join(resources, 'app', 'web', 'index.html'),
    engineEntry: join(resources, 'app', 'engine', 'src', 'index.ts'),
    toolsRoot: join(resources, 'tools'),
    // 正式机器上放 LOCALAPPDATA：机房若开漫游配置，APPDATA 会被同步到服务器导致登录卡死
    dataRoot: process.env.HUST_EXAM_DATA ?? join(localAppData, 'hust-exam'),
    logDir: join(userData, 'logs'),
    userData,
  }
}
