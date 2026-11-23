/**
 * 沙箱宿主（`runner-host.exe`）这一侧：自检、授权、把 spec 交给编译与运行。
 *
 * 规格见 `notes/design/共享/沙箱.md`。真正的容器创建在 `runner-host.exe` 里，这里只管三件事：
 *
 *  1. **自检**：跑一次 `runner-host --print-sid`；跑不起来就没有沙箱。**时机由调用方定**
 *     （判题器在预检里做，不在应用启动里 —— 启动时还不知道要判哪些语言）。
 *  2. **给工具链授权**：打包时已经授过（`pack_client.ps1` / `pack_grader.ps1`），这里**只校验**；
 *     缺了才补（先顶层可继承、再 `/T` 兜底），所以正常启动不碰那 7000 多个文件。
 *  3. **进题时给工作目录授权**：每道题/每个学生的临时目录不同，第一次用的时候授。
 *
 * 客户端引擎与判题器共用这一份。**判题器不降级**：不传 `allowUnisolated`，`HUST_EXAM_SANDBOX=0`
 * 对它无效；引擎保留开发机降级（工作区里的宿主/工具链带 AppContainer 标记，容器起不来）。
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { SandboxSpec } from './runner.ts'

const run = promisify(execFile)

export interface SandboxState {
  /** `runner-host.exe` 路径；`null` = 本次不隔离 */
  host: string | null
  /** 容器身份 SID */
  sid: string | null
  /** 给人看的一句话：开了还是为什么没开 */
  reason: string
}

export interface InitSandboxOptions {
  hostPath: string
  toolsRoot: string
  /**
   * 只有客户端引擎传 `true`：开发机上宿主/工具链在仓库里时允许不隔离。
   * 判题器不传（默认 strict），宿主起不来就返回 `host: null`，由预检拦按钮。
   */
  allowUnisolated?: boolean
  /** 仅 `allowUnisolated` 时有效：宿主或工具链在仓库里。 */
  inRepo?: boolean
  /** 测试注入；默认 `process.env`。 */
  env?: NodeJS.ProcessEnv
}

let state: SandboxState = { host: null, sid: null, reason: '还没自检' }
/** 已经授过权的目录：同一道题反复运行时不用重复跑 icacls */
const granted = new Set<string>()

/** 交给编译与运行的参数；`undefined` = 不隔离 */
export function sandboxSpec(): SandboxSpec | undefined {
  return state.host === null ? undefined : { host: state.host, maxProcs: 4 }
}

export function sandboxState(): SandboxState {
  return state
}

/** 启动时调一次。返回状态，调用方负责打日志 / 预检。 */
export async function initSandbox(options: InitSandboxOptions): Promise<SandboxState> {
  const env = options.env ?? process.env
  const allowUnisolated = options.allowUnisolated === true

  if (allowUnisolated && env.HUST_EXAM_SANDBOX === '0') {
    state = { host: null, sid: null, reason: '被 HUST_EXAM_SANDBOX=0 关掉' }
    return state
  }
  if (allowUnisolated && options.inRepo === true && env.HUST_EXAM_SANDBOX !== '1') {
    // 开发机：宿主/工具链在仓库里，容器起不来；直接关，别让编译跟着失败。
    state = {
      host: null,
      sid: null,
      reason: '容器宿主/工具链还在仓库里（开发机）—— 本机起不了容器，本次不隔离；要验沙箱请用绿色目录',
    }
    return state
  }
  if (!allowUnisolated && options.inRepo === true) {
    // strict 下不许对工作区里的工具链跑 icacls（会破坏 ACL 继承）。
    state = { host: null, sid: null, reason: '严格模式：容器宿主/工具链在工作区里，拒绝授权' }
    return state
  }
  if (!existsSync(options.hostPath)) {
    state = { host: null, sid: null, reason: `找不到容器宿主：${options.hostPath}` }
    return state
  }

  let sid: string
  try {
    // 自检：这一句能出来才说明宿主能跑（.NET 运行时在、文件可执行）
    const { stdout } = await run(options.hostPath, ['--print-sid'], { timeout: 15_000, windowsHide: true })
    sid = stdout.trim()
    if (!/^S-1-15-2-/.test(sid)) throw new Error(`不像容器身份：${sid}`)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    state = { host: null, sid: null, reason: `容器宿主起不来（${detail}）—— 本次不隔离` }
    return state
  }

  state = { host: options.hostPath, sid, reason: `已启用（${sid}）` }

  // 工具链只读：编译器要读自己的头文件与库。打包时已授权，这里通常是"校验通过"就结束。
  try {
    await ensureToolchainGranted(options.toolsRoot, sid)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    state = { host: null, sid: null, reason: `给工具链授权失败（${detail}）` }
    return state
  }

  return state
}

/** 进一道题 / 一个学生时确保它的工作目录授过权（读写）。没开沙箱时什么都不做。 */
export async function ensureWorkspaceGranted(dir: string): Promise<void> {
  if (state.host === null || state.sid === null) return
  if (granted.has(dir)) return
  await grant(dir, state.sid, true)
  granted.add(dir)
}

/**
 * 工具链只读授权：**校验优先**。打包脚本已经在包内 `resources\tools` 上授过
 * （`pack_client.ps1` / `pack_grader.ps1`），所以正常路径是抽样一次就返回；
 * 只有"包被 zip 解压丢了 ACL"或运行副本没授过时才补。补的时候先只给顶层加可继承的
 * ACE（7222 个文件的包实测 ~1 s），抽样仍读不到才退回 `/T`（逐个写，十几秒）。
 */
async function ensureToolchainGranted(dir: string, sid: string): Promise<void> {
  if (await toolchainReadable(dir, sid)) return
  await grant(dir, sid, false, false)
  if (await toolchainReadable(dir, sid)) return
  await grant(dir, sid, false, true)
  if (!(await toolchainReadable(dir, sid))) throw new Error('授权后抽样仍读不到（工具链 ACL 可能被锁死）')
}

/** 抽样：根目录 + 存在的 gcc / python，都要带这个 SID 的 ACE。 */
async function toolchainReadable(dir: string, sid: string): Promise<boolean> {
  const samples = [dir, join(dir, 'mingw', 'bin', 'gcc.exe'), join(dir, 'python', 'python.exe')]
  for (const path of samples) {
    if (path !== dir && !existsSync(path)) continue
    if (!(await aceHas(path, sid))) return false
  }
  return true
}

/** 查一个路径的 ACL 里有没有这个 SID（icacls 对 AppContainer 身份直接打 SID 文本）。 */
async function aceHas(path: string, sid: string): Promise<boolean> {
  try {
    const { stdout } = await run('icacls', [path], {
      timeout: 20_000,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    })
    return stdout.includes(sid)
  } catch {
    return false
  }
}

/** 给目录加一条 ACE。`write=false` 是只读+执行；`recursive=false` 只写顶层、靠继承。 */
async function grant(dir: string, sid: string, write: boolean, recursive = true): Promise<void> {
  const rights = write ? 'F' : 'RX'
  const args = [dir, '/grant', `*${sid}:(OI)(CI)${rights}`]
  if (recursive) args.push('/T')
  args.push('/C')
  // icacls 每个文件打一行，工具链几千个文件 —— 默认 1 MB 的 stdout 上限根本不够
  await run('icacls', args, {
    timeout: 120_000,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  })
}
