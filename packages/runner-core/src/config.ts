/**
 * runner-core 的路径与可调参数。
 *
 * 这个包被三个程序共用（客户端引擎、判题器、试卷编辑器），所以**路径不能写死**：
 * 每个宿主启动时调用 `configureRunnerCore()` 告诉它工具链在哪、工作区放哪。
 *
 * 环境变量 `HUST_EXAM_TOOLS` / `HUST_EXAM_DATA` 仍作为默认值保留——
 * 开发期各宿主不用显式配置，打包后再由宿主覆盖。
 */
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 包根目录（本文件在 src/ 或 dist/ 下，上一级即包根） */
export const RUNNER_CORE_ROOT = resolve(moduleDir(), '..')

/**
 * `import.meta.url` 在 esbuild 的 CJS 产物里是空的（主进程把 runner-core 打进了
 * `main.cjs`）。CJS 下有 `__dirname`，用它；ESM（worker / 引擎）下再用 import.meta。
 * 判题器/编辑器都会显式传 languagesDir / runtimeDir，这里的默认值只兜底。
 */
function moduleDir(): string {
  if (typeof __dirname === 'string' && __dirname !== '') return __dirname
  return dirname(fileURLToPath(import.meta.url))
}

export interface RunnerCoreOptions {
  /** 第三方二进制根（mingw / python），语言包里的 `{tools}` 展开成它 */
  toolsRoot: string
  /** 会话数据根：worktree 与 build 都在这下面 */
  dataRoot: string
  /**
   * 安装根：语言包里**相对路径**的工具链按它解析。
   * 缺省 = `dirname(toolsRoot)`，因为相对路径通常写成 `tools/mingw`。
   */
  installRoot: string
  /** 内置语言包目录；缺省用包自带的 languages/ */
  languagesDir: string
  /** 用户语言包目录（后期功能，仅练习模式） */
  userLanguagesDir: string
  /** 随包资源（prelude 等）；缺省用包自带的 runtime/ */
  runtimeDir: string
}

/** 只给宿主传想改的那几项 */
export type RunnerCoreOverrides = Partial<Omit<RunnerCoreOptions, 'installRoot' | 'userLanguagesDir'>> &
  Partial<Pick<RunnerCoreOptions, 'installRoot' | 'userLanguagesDir'>>

let overrides: RunnerCoreOverrides = {}

/** 宿主启动时调一次。多次调用按字段合并。 */
export function configureRunnerCore(next: RunnerCoreOverrides): void {
  overrides = { ...overrides, ...next }
}

/** 当前生效的配置。每次调用都重新算（读环境变量很便宜，且允许测试里改）。 */
export function options(): RunnerCoreOptions {
  const toolsRoot = resolve(
    overrides.toolsRoot ??
      process.env.HUST_EXAM_TOOLS ??
      join(process.env.HUST_EXAM_REPO_ROOT ?? process.cwd(), 'tools'),
  )
  const dataRoot = resolve(
    overrides.dataRoot ??
      process.env.HUST_EXAM_DATA ??
      // 用 LOCALAPPDATA 而不是 APPDATA：机房若开了漫游用户配置，
      // 几百 MB 的工作区会被同步到服务器，登录能卡死
      join(process.env.LOCALAPPDATA ?? process.env.APPDATA ?? process.cwd(), 'hust-exam'),
  )
  return {
    toolsRoot,
    dataRoot,
    installRoot: resolve(overrides.installRoot ?? dirname(toolsRoot)),
    languagesDir: resolve(overrides.languagesDir ?? join(RUNNER_CORE_ROOT, 'languages')),
    userLanguagesDir: resolve(overrides.userLanguagesDir ?? join(dataRoot, 'languages')),
    runtimeDir: resolve(overrides.runtimeDir ?? join(RUNNER_CORE_ROOT, 'runtime')),
  }
}

// ── 与路径无关的固定参数 ────────────────────────────────

/**
 * 运行超时默认值（毫秒）。
 *
 * 这只是**预设比对**用的防死循环上限，不是判题时限（判分在服务端，另有一套）。
 * 题目可以用 `CodeAnswer.timeLimitMs` 覆盖；自定义运行不限时（见 api.ts）。
 */
export const DEFAULT_TIMEOUT_MS = 10_000
/** 题目级时限的上限，防止试卷里写个 300000 把学生晾在那儿 */
export const MAX_TIMEOUT_MS = 60_000

/**
 * 学生程序的内存上限（MB）。
 *
 * 这不是判题标准（判分的内存限制在答案文件里），只是**别让一个失控程序把机器拖死**。
 * 正常 C 作业只有几 MB，512 MB 是 100 倍余量；8 GB 机器上占 6%，不会触发换页风暴。
 */
export const DEFAULT_MEMORY_LIMIT_MB = 512
/** 多久查一次子进程内存；漏检窗口越大越容易多吃几百 MB */
export const MEMORY_POLL_MS = 500
/** 单次运行的输出上限（字节），超出截断并终止 */
export const MAX_OUTPUT_BYTES = 2 * 1024 * 1024
/** 编译超时（毫秒）——比运行宽松得多 */
export const BUILD_TIMEOUT_MS = 20_000
