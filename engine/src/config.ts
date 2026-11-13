/**
 * 引擎（宿主）自己的路径与参数。
 *
 * 编译/运行相关的参数不在这里——那些在 `@hust-exam/runner-core`，
 * 三个程序共用同一份。这里只放**引擎这个宿主**才关心的东西：
 * 装在哪、数据放哪、监听哪个端口。
 */
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

/** engine/ 目录 */
export const ENGINE_ROOT = resolve(here, '..')
/** 仓库根 */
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

/** 只监听本机：学生机上的引擎不给局域网用 */
export const HOST = '127.0.0.1'
export const PORT = Number(process.env.HUST_EXAM_ENGINE_PORT ?? 5731)
