/**
 * 沙箱（引擎这一侧）：自检、授权、把 spec 交给编译与运行。
 *
 * 规格见 `notes/design/共享/沙箱.md`。真正的容器创建在 `runner-host.exe` 里，
 * 这里只管三件事：
 *
 *  1. **启动时自检**：跑一次 `runner-host --print-sid`。跑不起来就降级（不隔离），
 *     并把原因打进日志——开发机上必然失败（工作区标记），生产包里应该成功。
 *  2. **给工具链授权**：编译器要读 `tools\mingw`，那份是固定的，一次就够（缺了补）。
 *  3. **进题时给工作目录授权**：每道题的目录不同，第一次用的时候授。
 *
 * 授权就是往目录的 ACL 上加一条"允许容器身份读写/只读"。容器身份（SID）由名字派生，
 * 删了重建不变，所以打包时可以预先算出来授好（见规格 §6）。
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import type { SandboxSpec } from '@hust-exam/runner-core'

const run = promisify(execFile)

export interface SandboxState {
  /** `runner-host.exe` 路径；`null` = 本次不隔离 */
  host: string | null
  /** 容器身份 SID */
  sid: string | null
  /** 给人看的一句话：开了还是为什么没开 */
  reason: string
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

/** 引擎启动时调一次。返回状态，调用方负责打日志。 */
export async function initSandbox(
  hostPath: string,
  toolsRoot: string,
  inRepo = false,
): Promise<SandboxState> {
  if (process.env.HUST_EXAM_SANDBOX === '0') {
    state = { host: null, sid: null, reason: '被 HUST_EXAM_SANDBOX=0 关掉' }
    return state
  }
  if (inRepo && process.env.HUST_EXAM_SANDBOX !== '1') {
    // 开发机：宿主在仓库里，容器起不来（工作区标记）。直接关，别让编译跟着失败
    state = {
      host: null,
      sid: null,
      reason: '容器宿主还在仓库里（开发机）—— 本机起不了容器，本次不隔离；要验沙箱请用绿色目录',
    }
    return state
  }
  if (!existsSync(hostPath)) {
    state = { host: null, sid: null, reason: `找不到容器宿主：${hostPath}` }
    return state
  }

  let sid: string
  try {
    // 自检：这一句能出来才说明宿主能跑（.NET 运行时在、文件可执行）
    const { stdout } = await run(hostPath, ['--print-sid'], { timeout: 15_000, windowsHide: true })
    sid = stdout.trim()
    if (!/^S-1-15-2-/.test(sid)) throw new Error(`不像容器身份：${sid}`)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    state = { host: null, sid: null, reason: `容器宿主起不来（${detail}）—— 本次不隔离` }
    return state
  }

  state = { host: hostPath, sid, reason: `已启用（${sid}）` }

  // 工具链只读：编译器要读自己的头文件与库
  try {
    await grant(toolsRoot, sid, false)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    state = { host: null, sid: null, reason: `给工具链授权失败（${detail}）` }
    return state
  }

  return state
}

/** 进一道题时确保它的工作目录授过权（读写）。没开沙箱时什么都不做。 */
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
