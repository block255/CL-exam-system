/**
 * 引擎的路径与可调参数。
 *
 * 所有"东西放哪"的判断集中在这里，避免各模块各写一份。
 * 三个环境变量给开发/调试留口子，正式安装包里都不设。
 */
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

/** engine/ 目录 */
export const ENGINE_ROOT = resolve(here, '..')
export const REPO_ROOT = resolve(ENGINE_ROOT, '..')

/**
 * 第三方二进制根（mingw / python / clangd / pyright）。
 * 开发期 = 仓库 `tools\`；打包后 = `<安装目录>\resources\tools`。
 */
export const TOOLS_ROOT = resolve(process.env.HUST_EXAM_TOOLS ?? join(REPO_ROOT, 'tools'))

/**
 * 会话数据根。
 *
 * 用 LOCALAPPDATA 而不是 APPDATA：机房若开了漫游用户配置，几百 MB 的工作区
 * 会被同步到服务器，登录能卡死。
 */
export const DATA_ROOT = resolve(
  process.env.HUST_EXAM_DATA ??
    join(process.env.LOCALAPPDATA ?? process.env.APPDATA ?? REPO_ROOT, 'hust-exam'),
)

/** 内置语言包目录（考试模式只认这里，见架构方案 §10.1） */
export const BUILTIN_LANG_DIR = join(ENGINE_ROOT, 'languages')
/** 用户语言包目录（后期功能，仅练习模式） */
export const USER_LANG_DIR = join(DATA_ROOT, 'languages')
/** 引擎随包资源（prelude 等） */
export const RUNTIME_DIR = join(ENGINE_ROOT, 'runtime')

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
 * 这不是判题标准（判分的内存限制在服务端），只是**别让一个失控程序把机房机器拖死**。
 * 正常 C 作业只有几 MB，512 MB 是 100 倍余量；8 GB 机器上占 6%，不会触发换页风暴。
 */
export const DEFAULT_MEMORY_LIMIT_MB = 512
/** 多久查一次子进程内存；漏检窗口越大越容易多吃几百 MB */
export const MEMORY_POLL_MS = 500
/** 单次运行的输出上限（字节），超出截断并终止 */
export const MAX_OUTPUT_BYTES = 2 * 1024 * 1024
/** 编译超时（毫秒）——比运行宽松得多 */
export const BUILD_TIMEOUT_MS = 20_000
