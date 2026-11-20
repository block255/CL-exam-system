/**
 * 调试适配器：怎么把 gdb / debugpy 起来，以及怎么把它们收干净。
 *
 * 上层只认 `AdapterHandle`——不管对面是一个进程（gdb 走 stdio）还是一条 TCP（debugpy）。
 * 这也是"一套 DAP 客户端带两个语言"的落点。
 */
import { spawn } from 'node:child_process'
import { connect, createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import type { SandboxSpec } from '@hust-exam/runner-core'
import { trackChild } from '../child-track.ts'
import { TOOLS_ROOT } from '../config.ts'

export interface AdapterHandle {
  /** 适配器 → 我们 */
  input: NodeJS.ReadableStream
  /** 我们 → 适配器 */
  output: NodeJS.WritableStream
  onExit(listener: (code: number | null) => void): void
  /** 收掉适配器（连带它拉起的被调试进程） */
  kill(): void
  /** 适配器自己的 stderr：gdb 的 Python 警告、debugpy 的启动输出，失败时给界面看 */
  diagnostics(): string
}

const DIAG_KEEP = 4000

/**
 * gdb：`--interpreter=dap`，DAP 走 stdio。
 *
 * 三个细节都有实测原因：-nx 是别读 gdbinit（winlibs 那份里面的 STL pretty printer 缺文件，会报
 * No module named ''libstdcxx'' 并污染 stderr）；另两个环境是硬要求（少一个就 `Fatal Python error` 直接退出）：
 *  - `PYTHONHOME` 指向 mingw 根（下面有 `lib\python3.9`）
 *  - `--data-directory` 指向 `share\gdb`（DAP 服务器本身是 Python 脚本，就在那里）
 *
 * 给了 `sandbox` 就走容器：gdb 与它拉起的 inferior 一起关起来。DAP 帧走 stdin/stdout，
 * `runner-host` 会原样转发（它的 stdin 继承自引擎的管道）。**实测容器里 gdb 能下断点、
 * 能跑 inferior、能 print**；代价是 `libstdcxx` 的 pretty printer 告警（C++ 的 STL 变量
 * 显示会退化，C 不受影响）。
 */
/**
 * gdb 的环境：`PYTHONHOME` 指到 mingw 根，**`bin` 必须在 PATH 最前面**。
 *
 * 后者是 2026-11-20 找出来的根因：被调试程序要加载随包的 `libstdc++-6.dll` /
 * `libgcc_s_seh-1.dll` / `libwinpthread-1.dll`，PATH 里没有这一条时它起不来（或起来就退），
 * gdb 于是根本不会停在 main —— `setBreakpoints` / `continue` 全部落空，
 * 界面上只剩一个"调试中"，程序却早没了。编译与运行测试走 `envWithToolchain()`，两边必须对齐。
 */
export function gdbEnv(root: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...base,
    PYTHONHOME: root,
    PATH: `${join(root, 'bin')};${base.PATH ?? ''}`,
  }
}

export function startGdbAdapter(input: { sandbox?: SandboxSpec; cwd?: string } = {}): AdapterHandle {
  const root = join(TOOLS_ROOT, 'mingw')
  const exe = join(root, 'bin', 'gdb.exe')
  const args = ['-nx', '--interpreter=dap', `--data-directory=${join(root, 'share', 'gdb')}`]
  const env = gdbEnv(root)

  const child =
    input.sandbox === undefined
      ? spawn(exe, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
      : spawn(
          input.sandbox.host,
          ['--exe', exe, '--cwd', input.cwd ?? process.cwd(), ...(args.length > 0 ? ['--', ...args] : [])],
          { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
        )

  return wrapChild(child, 'gdb')
}

/**
 * debugpy：它自己听一个本地端口，DAP 走 TCP。
 *
 * 和 gdb 的两处差别：
 *  1. 端口要先挑一个空的（`--listen 0` 不会告诉我们实际端口）
 *  2. 它的 stdin 是**空着的** —— 学生程序的 `input()` 就直接读它，所以调试输入从这里喂
 */
export async function startDebugpyAdapter(
  input: { scriptPath: string; cwd: string; stdinText?: string },
): Promise<AdapterHandle> {
  const python = join(TOOLS_ROOT, 'python', 'python.exe')
  const port = await freePort()
  const child = spawn(
    python,
    [
      '-Xfrozen_modules=off', // 不关掉它会漏断点（debugpy 自己也会提示）
      '-m',
      'debugpy',
      '--listen',
      `127.0.0.1:${port}`,
      '--wait-for-client',
      input.scriptPath,
    ],
    {
      cwd: input.cwd,
      env: { ...process.env, PYDEVD_DISABLE_FILE_VALIDATION: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    },
  )

  const handle = wrapChild(child, 'debugpy')

  // 调试输入：启动前一次给全，写完就 EOF
  if (child.stdin !== null) {
    child.stdin.write(input.stdinText ?? '')
    child.stdin.end()
  }

  const socket = await connectWithRetry(port, 15_000)
  return {
    input: socket,
    output: socket,
    onExit: (listener) => {
      socket.once('close', () => listener(null))
      handle.onExit(listener)
    },
    kill: () => {
      socket.destroy()
      handle.kill()
    },
    diagnostics: handle.diagnostics,
  }
}

function wrapChild(child: ReturnType<typeof spawn>, tag: string): AdapterHandle {
  // 引擎退出时一起带走：debugpy 不在容器里，Job 兜不住它
  trackChild(child)
  let diag = ''
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => {
    diag = (diag + chunk).slice(-DIAG_KEEP)
  })

  const exitListeners = new Set<(code: number | null) => void>()
  child.on('close', (code) => {
    for (const listener of exitListeners) listener(code)
  })
  child.on('error', (err) => {
    diag = (diag + `\n[${tag}] ${err.message}`).slice(-DIAG_KEEP)
  })

  if (child.stdout === null || child.stdin === null) {
    throw new Error(`${tag} 的三条标准流没有全部打开，起不来`)
  }

  return {
    input: child.stdout,
    output: child.stdin,
    onExit: (listener) => {
      exitListeners.add(listener)
    },
    kill: () => {
      try {
        child.kill()
      } catch {
        /* 已经死了 */
      }
    },
    diagnostics: () => diag,
  }
}

/** 挑一个本机空闲端口（listen(0) 让系统给，拿到就关） */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => {
        if (port === 0) reject(new Error('挑不到空闲端口'))
        else resolve(port)
      })
    })
  })
}

/** debugpy 起来要一点时间，连不上就重试 */
function connectWithRetry(port: number, timeoutMs: number): Promise<Socket> {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = connect(port, '127.0.0.1')
      socket.once('error', () => {
        socket.destroy()
        if (Date.now() > deadline) {
          reject(new Error(`debugpy 在 ${timeoutMs} ms 内没有开始监听 ${port}`))
          return
        }
        setTimeout(attempt, 120)
      })
      socket.once('connect', () => resolve(socket))
    }
    attempt()
  })
}
