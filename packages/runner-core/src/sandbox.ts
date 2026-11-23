/**
 * 沙箱宿主（`runner-host.exe`）这一侧：自检、授权、把 spec 交给编译与运行。
 *
 * 规格见 `notes/design/共享/沙箱.md`。真正的容器创建在 `runner-host.exe` 里，这里只管三件事：
 *
 *  1. **启动自检**：跑一次 `runner-host --print-sid`；跑不起来就没有沙箱。
 *  2. **给工具链授权**：编译器要读 `tools\mingw` / `tools\python`，那份是固定的，一次就够。
 *  3. **进题时给工作目录授权**：每道题/每个学生的临时目录不同，第一次用的时候授。
 *
 * 客户端引擎与判题器共用这一份。**判题器不降级**：不传 `allowUnisolated`，`HUST_EXAM_SANDBOX=0`
 * 对它无效；引擎保留开发机降级（工作区里的宿主/工具链带 AppContainer 标记，容器起不来）。
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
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

  // 工具链只读：编译器要读自己的头文件与库
  try {
    await grant(options.toolsRoot, sid, false)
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

/** 给目录加一条 ACE。`write=false` 是只读+执行。 */
async function grant(dir: string, sid: string, write: boolean): Promise<void> {
  const rights = write ? 'F' : 'RX'
  // icacls 每个文件打一行，工具链几千个文件 —— 默认 1 MB 的 stdout 上限根本不够
  await run('icacls', [dir, '/grant', `*${sid}:(OI)(CI)${rights}`, '/T', '/C'], {
    timeout: 120_000,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  })
}
