/**
 * 沙箱宿主（`runner-host.exe`）这一侧：自检、授权、把 spec 交给编译与运行。
 *
 * 规格见 `notes/design/共享/沙箱.md`。真正的容器创建在 `runner-host.exe` 里，这里只管三件事：
 *
 *  1. **自检**：跑一次 `runner-host --print-sid --create`；跑不起来就没有沙箱。**时机由调用方定**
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
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { SandboxSpec } from './runner.ts'

const run = promisify(execFile)

/** AppContainer 里跑什么来验 TEMP 可写：cmd 是系统目录里的，容器默认可读可执行。 */
const PROBE_CMD = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe')

export interface SandboxState {
  /** `runner-host.exe` 路径；`null` = 本次不隔离 */
  host: string | null
  /** 容器身份 SID */
  sid: string | null
  /** 给人看的一句话：开了还是为什么没开 */
  reason: string
  /**
   * "容器写自己的 TEMP"探针结果（只在调用方要了 `probeTemp` 时有）：
   * 编译器的临时文件就写 `AC\Temp`，那个目录没有容器 SID 的写权限时，
   * gcc 会报 `Cannot create temporary file ... Permission denied`，用例则起不来进程。
   */
  temp?: { ok: boolean; reason?: string }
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
  /** 跑一次"容器写自己的 TEMP"探针（判题器预检要；客户端启动不必）。 */
  probeTemp?: boolean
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
    // 自检：这一句能出来才说明宿主能跑（.NET 运行时在、文件可执行）。
    // `--create` 只在这里出现：预检时把 profile 建好（缺了才建，带跨进程互斥）；
    // 运行期的 children 一律只带 `--exe`，runner-host 内部按注册表判断 profile 在不在、永不创建。
    const { stdout } = await run(options.hostPath, ['--print-sid', '--create'], { timeout: 15_000, windowsHide: true })
    sid = stdout.trim()
    if (!/^S-1-15-2-/.test(sid)) throw new Error(`不像容器身份：${sid}`)
  } catch (err) {
    const detail = hostErrorText(err)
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

  // 容器写不写得进自己的 TEMP：这才是运行期最容易坏、而 `--print-sid` 查不到的东西。
  if (options.probeTemp === true) {
    const temp = await probeContainerTemp(options.hostPath)
    state = temp.ok ? { ...state, temp } : { ...state, temp, reason: `已启用（${sid}），但容器写不了自己的 TEMP` }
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
 * 工具链只读授权：**校验优先**。安装器在装的时候就授过（`scripts\installer\installer.nsi`），
 * 所以正常路径是抽样一次就返回；只有"包被 zip 解压丢了 ACL"或运行副本没授过时才补。
 * 补的时候先只给顶层加可继承的 ACE（7222 个文件的包实测 ~1 s），抽样仍读不到才退回 `/T`（逐个写，十几秒）。
 *
 * 补不动的典型场景：安装器提权装到 `D:\...`，目录 Owner=Administrators，普通用户只有 Modify
 * （不含 WRITE_DAC）→ icacls 直接被拒。这条必须说人话，否则用户看到"ACL 可能被锁死"只会懵。
 */
async function ensureToolchainGranted(dir: string, sid: string): Promise<void> {
  if (await toolchainReadable(dir, sid)) return
  await grant(dir, sid, false, false)
  if (await toolchainReadable(dir, sid)) return
  await grant(dir, sid, false, true)
  if (!(await toolchainReadable(dir, sid))) {
    throw new Error('当前账户改不了安装目录的权限（它属于管理员）。请用管理员身份运行一次，或重装本程序')
  }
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

/**
 * 预检用：**真的在容器里往 `%TEMP%` 写一个文件**再读回来。
 *
 * 为什么不用 `--print-sid` 代替：它只说明"宿主能跑、注册表里查到了 profile"，
 * 不说明容器起得来、也不说明容器能写自己的 TEMP。两次真实事故都在这条探针上：
 * 2026-11-24（profile 被并发重建，AC\Temp 短暂没写权限）与 2026-11-25
 * （profile 压根没被创建，`--print-sid` 却因为 derive 是纯哈希而全绿）。
 *
 * 失败原因分三段报（建 profile / 写探针脚本 / 容器里起 cmd），并带 runner-host 的
 * stderr 首行——退出码 2 有好几种来源，不带那行就分不出来。
 */
export async function probeContainerTemp(hostPath: string): Promise<{ ok: boolean; reason?: string }> {
  let script = ''
  let output = ''
  let dir = ''
  try {
    // A) 建 profile、拿容器自己的 TEMP 目录
    try {
      const { stdout } = await run(hostPath, ['--print-temp', '--create'], { timeout: 20_000, windowsHide: true })
      dir = stdout.trim().split(/\r?\n/).pop() ?? ''
    } catch (error) {
      return { ok: false, reason: `建 profile 失败（${hostErrorText(error)}）` }
    }
    if (dir === '' || !existsSync(dir)) {
      return { ok: false, reason: `--print-temp 没给出可用目录（${dir === '' ? '无输出' : dir}）` }
    }

    script = join(dir, 'hust-exam-probe.cmd')
    output = join(dir, 'hust-exam-probe.txt')
    // 用 `%~dp0`（脚本所在目录）而不是把绝对路径写进 .cmd：
    // 用户名里带中文时，cmd 按 GBK 读 UTF-8 脚本会把路径拆坏。内容保持纯 ASCII。
    try {
      await writeFile(script, 'echo ok> "%~dp0hust-exam-probe.txt"\r\n', 'utf8')
      await rm(output, { force: true })
    } catch (error) {
      return { ok: false, reason: `写不了探针脚本（${dir}：${error instanceof Error ? error.message : String(error)}）` }
    }

    // B) 在容器里跑它——这一步才能证明"容器能起进程、而且能写自己的 TEMP"
    try {
      await run(hostPath, ['--exe', PROBE_CMD, '--cwd', dir, '--', '/c', script], {
        timeout: 20_000,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      })
    } catch (error) {
      return { ok: false, reason: `容器里起 cmd 失败（${hostErrorText(error)}）` }
    }

    // C) 子进程自己退出码是 0 也不代表写进去了，读回来才算
    const text = existsSync(output) ? (await readFile(output, 'utf8')).trim() : ''
    if (text !== 'ok') {
      return { ok: false, reason: `容器进程没能把探针文件写进自己的 TEMP（${text === '' ? '没有产出文件' : text}）` }
    }
    return { ok: true }
  } finally {
    if (script !== '') await rm(script, { force: true }).catch(() => undefined)
    if (output !== '') await rm(output, { force: true }).catch(() => undefined)
  }
}

/**
 * 把 `execFile` 的失败变成一句能看懂的话：退出码 + runner-host 的 stderr 首行。
 *
 * **stderr 一定要带上**：runner-host 退出码 2 至少有四种来源（建 profile 失败 /
 * profile 不存在 / 属性列表失败 / `CreateProcess` 被拒），不带这一行，四者在界面上
 * 一模一样——2026-11-25 排查同学机器时就是被这一点卡住的。
 */
function hostErrorText(error: unknown): string {
  const boxed = error as { code?: unknown; stderr?: unknown; message?: unknown }
  const code =
    typeof boxed.code === 'number' ? `runner-host 退出码 ${boxed.code}` : typeof boxed.code === 'string' ? boxed.code : '退出码未知'
  const stderr = typeof boxed.stderr === 'string' ? boxed.stderr : ''
  const first = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== '')
  if (first !== undefined) return `${code}：${first.slice(0, 200)}`
  const message = typeof boxed.message === 'string' ? boxed.message.trim() : ''
  return message === '' ? code : `${code}：${message.slice(0, 200)}`
}
