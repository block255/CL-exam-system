/**
 * 壳里所有路径的唯一出处。
 *
 * 两套形态差得远，别在别处再算一遍：
 *  - 开发：仓库里跑，引擎是 TS 源码、工具链在 `tools\`
 *  - 打包：绿色目录，资源在 `<exe>\resources\`，工具链在 `resources\tools`
 *
 * 打包后**不能**用 `import.meta.url` 之类推路径：那是给被打包代码用的，
 * 壳自己要知道"安装目录在哪"，只有 `process.resourcesPath` 说得准。
 *
 * `homeDir`（`userData`）由调用方从 `desktop-kit` 的 `resolveHomeDir()` 拿——
 * 那份逻辑三个壳共用，别在这里再算一遍。
 */
import { app } from 'electron'
import { join, resolve } from 'node:path'
import { IS_DEBUG } from './edition'

/** 开发期仓库根：本文件被打包到 `desktop\dist\main.cjs`，往上两级就是仓库 */
const DEV_REPO = resolve(__dirname, '..', '..')

/**
 * 数据根目录名：`hust-exam` / `hust-exam-debug`。
 *
 * 两个版本**绝不共用** `sessions\`：debug 版会关 gcc 诊断、退全屏锁定，交出来的卷是脏的，
 * 混进正常版的存档里连"哪份是脏的"都分不出来（ADR-040）。
 */
const DATA_DIR = IS_DEBUG ? 'hust-exam-debug' : 'hust-exam'

export interface AppPaths {
  dev: boolean
  /** 前端产物入口（`loadFile` 用） */
  webIndex: string
  /** 引擎入口（`.ts`，由 Electron 自带的 Node 跑） */
  engineEntry: string
  /** 第三方二进制根（语言包里的 `{tools}`） */
  toolsRoot: string
  /**
   * 容器宿主 `runner-host.exe`（沙箱用，规格 `notes/design/共享/沙箱.md`）。
   * 开发期在 `打包暂存\runner-host\` 里 —— 那个位置**起不了容器**（工作区标记），引擎自检会降级。
   */
  runnerHost: string
  /** 会话数据根（作答存档、编译产物） */
  dataRoot: string
  /**
   * 安装目录 = 放 `client.json` 的第一位置。
   * 打包后是 exe 所在目录（`resources\` 的上一级），开发期是仓库根。
   */
  installDir: string
  /** 日志目录 */
  logDir: string
  /** Chromium 用户目录（必须显式指定，别用 %APPDATA%） */
  userData: string
}

export function resolvePaths(homeDir: string): AppPaths {
  const dev = !app.isPackaged
  const localAppData = process.env.LOCALAPPDATA ?? app.getPath('appData')
  const userData = homeDir

  if (dev) {
    return {
      dev,
      webIndex: join(DEV_REPO, 'app', 'dist', 'index.html'),
      engineEntry: join(DEV_REPO, 'engine', 'src', 'index.ts'),
      toolsRoot: process.env.HUST_EXAM_TOOLS ?? join(DEV_REPO, 'tools'),
      runnerHost: join(DEV_REPO, '打包暂存', 'runner-host', 'runner-host.exe'),
      // 沙箱里 gcc 的孙子进程只能写工作区 → 开发期数据落在项目 测试运行\ 里（工程配置 §3.1）
      dataRoot: process.env.HUST_EXAM_DATA ?? join(DEV_REPO, '测试运行', IS_DEBUG ? 'desktop-data-debug' : 'desktop-data'),
      installDir: DEV_REPO,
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
    runnerHost: join(resources, 'runner-host.exe'),
    // 正式机器上放 LOCALAPPDATA：机房若开漫游配置，APPDATA 会被同步到服务器导致登录卡死
    dataRoot: process.env.HUST_EXAM_DATA ?? join(localAppData, DATA_DIR),
    installDir: resolve(resources, '..'),
    logDir: join(userData, 'logs'),
    userData,
  }
}
