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

/**
 * 容器宿主 `runner-host.exe`（规格见 `notes/design/共享/沙箱.md`）。
 *
 * - 打包后：`<安装目录>\resources\runner-host.exe`，由壳通过 `HUST_EXAM_RUNNER_HOST` 传进来
 * - 开发期：仓库 `_cache\runner-host\`。**这个位置跑不起来**（工作区里的文件带 AppContainer
 *   capability 标记，从那起的进程不能创建容器进程），所以自检会失败、沙箱自动降级。
 */
export const RUNNER_HOST = resolve(
  process.env.HUST_EXAM_RUNNER_HOST ?? join(REPO_ROOT, '_cache', 'runner-host', 'runner-host.exe'),
)

/**
 * 容器宿主是不是还在仓库里（= 开发机）。
 *
 * 工作区里的文件带 AppContainer capability 标记，从它们起的进程**已经在半个容器里**，
 * 再创建容器进程会被拒。所以开发机上的沙箱只能关掉——要验沙箱得用绿色目录。
 * 显式设 `HUST_EXAM_SANDBOX=1` 可以强行试（排障用）。
 */
export const RUNNER_HOST_IN_REPO = RUNNER_HOST.startsWith(REPO_ROOT)

/**
 * 工具链是不是还在仓库里。
 *
 * 沙箱启动时会给工具链授只读权限，而 `icacls /T` 会**破坏 `tools\` 的 ACL 继承**：
 * 之后 `tools\` 下的程序全部执行被拒（clangd 报 permission denied、gcc 找不到 cc1）。
 * 所以只要工具链在仓库里，就**一律不开沙箱**——开发机用绿色目录验。
 */
export const TOOLS_IN_REPO = TOOLS_ROOT.startsWith(REPO_ROOT)
