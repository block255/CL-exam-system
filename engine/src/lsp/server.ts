/**
 * 一个语言服务会话：起进程 → initialize → 打开文件 → 转发请求 → 收尾。
 *
 * 上层（`index.ts` 的 LspSlot 与 `api.ts`）只认这个接口，不认识 LSP 的消息形态。
 *
 * 三条设计约束（来自 notes/design/客户端/语言智能.md）：
 *  1. **内容走协议**：打开的文件用全文同步（`didOpen` / `didChange`），正常打字不碰磁盘。
 *     但**切走的那个文件要落一次盘**——它作为 `#include` 目标时，clangd 读的是磁盘。
 *  2. **失败即旁路**：起不来就把原因返回给上层，界面只显示一行，绝不抛到学生面前。
 *  3. **收尾要干净**：`shutdown` → `exit` → kill 兜底，别留下孤儿进程。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import type {
  LspCompletionItem,
  LspDefinitionResult,
  LspDiagnosticItem,
  LspHoverResult,
  LspPosition,
  SourceFile,
} from '@hust-exam/shared'
import {
  envWithToolchain,
  resolveLsp,
  type LanguagePack,
  type QuestionPaths,
} from '@hust-exam/runner-core'
import { LspClient } from './client.ts'
import { prepareMirror } from './mirror.ts'
import {
  completionKind,
  diagnosticSeverity,
  fileUri,
  fromLsp,
  fromLspRange,
  hoverMarkdown,
  relativeOf,
  toLsp,
} from './rewrite.ts'

export interface LspHooks {
  /** 服务推上来的诊断（已换算成工作区相对路径与 1 起的行列） */
  onDiagnostics(path: string, diagnostics: LspDiagnosticItem[]): void
  /** 服务自己死了（不是我们主动收的） */
  onFailed(reason: string): void
}

export interface LspSession {
  readonly id: string
  /** 镜像目录（诊断与跳转的边界） */
  readonly dir: string
  focus(path: string, content: string): Promise<void>
  change(path: string, content: string): void
  completion(path: string, position: LspPosition): Promise<LspCompletionItem[]>
  hover(path: string, position: LspPosition): Promise<LspHoverResult | undefined>
  definition(path: string, position: LspPosition): Promise<LspDefinitionResult | undefined>
  stop(): Promise<void>
}

export interface StartLspParams {
  pack: LanguagePack
  paths: QuestionPaths
  files: SourceFile[]
  activePath: string
  hooks: LspHooks
}

/** `initialize` 要读内置头文件，1 秒不够 */
const INITIALIZE_TIMEOUT_MS = 10_000
/** 补全这类交互请求宁可没结果，也不要把界面卡住 */
const INTERACTIVE_TIMEOUT_MS = 1000

export async function startLspSession(
  params: StartLspParams,
): Promise<{ ok: true; session: LspSession } | { ok: false; reason: string }> {
  const spec = resolveLsp(params.pack)
  if (spec === undefined) return { ok: false, reason: `语言包 ${params.pack.id} 没有 lsp 段` }

  let mirror: Awaited<ReturnType<typeof prepareMirror>>
  try {
    mirror = await prepareMirror(params.pack, params.paths, params.files)
  } catch (err) {
    return { ok: false, reason: `建镜像目录失败：${(err as Error).message}` }
  }

  const env = envWithToolchain(params.pack)
  // TMP/TEMP 指进镜像：clangd 要写 PCH 临时文件，而系统 TEMP 在受限环境/机房还原卡下
  // 未必可写（实测这里就报过 "Could not create temporary file for PCH"）。
  // 和 runner-core 给学生程序指 build/tmp 是同一条理由。
  const tempDir = join(mirror.dir, '.tmp')
  await mkdir(tempDir, { recursive: true }).catch(() => undefined)
  env.TMP = tempDir
  env.TEMP = tempDir
  const [program, ...args] = spec.command
  let child: ChildProcess
  try {
    child =
      spec.runtime === 'node'
        ? spawn(process.execPath, spec.command, {
            cwd: mirror.dir,
            env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
          })
        : spawn(program as string, args, {
            cwd: mirror.dir,
            env,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
          })
  } catch (err) {
    return { ok: false, reason: `起不了语言服务：${(err as Error).message}` }
  }

  let stderrTail = ''
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-2000)
  })

  const contents = new Map<string, string>()
  const versions = new Map<string, number>()
  for (const file of params.files) contents.set(file.path, file.content)

  let openPath: string | null = null
  let stopping = false
  let dead = false

  const fail = (reason: string): void => {
    if (stopping || dead) return
    dead = true
    params.hooks.onFailed(reason)
  }

  child.on('error', (err) => {
    fail(`语言服务起不来：${err.message}`)
  })
  child.on('exit', (code, signal) => {
    if (stopping) return
    // 完整 stderr 只进引擎日志：状态栏只能放一句话（否则一条日志能把整条底栏撑爆）
    const tail = stderrTail.trim()
    if (tail !== '') console.warn(`[engine] 语言服务 stderr（末尾 500 字）：${tail.slice(-500)}`)
    // Windows 上被强杀时 code 是 4294967295（= -1），别把这个数字糊到学生脸上
    const how = code === null || code < 0 ? '被终止' : `code ${code}`
    fail(`语言服务意外退出（${how}）`)
  })

  const client = new LspClient({
    input: child.stdout as NodeJS.ReadableStream,
    output: child.stdin as NodeJS.WritableStream,
    onNotification: (method, payload) => {
      if (method !== 'textDocument/publishDiagnostics') return
      const data = payload as {
        uri?: string
        diagnostics?: { range: { start: { line: number; character: number }; end: { line: number; character: number } }; severity?: number; message: string }[]
      }
      const rel = relativeOf(mirror.dir, data.uri ?? '')
      if (rel === undefined) return // 标准库头之类的：不归本题界面管
      params.hooks.onDiagnostics(
        rel,
        (data.diagnostics ?? []).map((item) => ({
          severity: diagnosticSeverity(item.severity),
          message: item.message,
          range: fromLspRange(item.range),
        })),
      )
    },
    onReverseRequest: (method) => {
      console.log(`[engine] 语言服务发来反向请求（已回 null）：${method}`)
    },
  })

  const languageId = params.pack.monaco ?? params.pack.id
  const uriOf = (path: string): string => fileUri(join(mirror.dir, path))

  const didOpen = (path: string): void => {
    const version = (versions.get(path) ?? 0) + 1
    versions.set(path, version)
    client.notify('textDocument/didOpen', {
      textDocument: { uri: uriOf(path), languageId, version, text: contents.get(path) ?? '' },
    })
    openPath = path
  }

  try {
    await client.request(
      'initialize',
      {
        processId: process.pid,
        clientInfo: { name: 'hust-exam-client', version: '0.1.0' },
        rootUri: fileUri(mirror.dir),
        workspaceFolders: [{ uri: fileUri(mirror.dir), name: 'exam' }],
        capabilities: {
          workspace: { workspaceFolders: true, configuration: false },
          textDocument: {
            synchronization: { dynamicRegistration: false, didSave: false, willSave: false },
            completion: {
              completionItem: { snippetSupport: false, documentationFormat: ['markdown', 'plaintext'] },
            },
            hover: { contentFormat: ['markdown', 'plaintext'] },
            definition: {},
            publishDiagnostics: { relatedInformation: false },
          },
        },
      },
      INITIALIZE_TIMEOUT_MS,
    )
    client.notify('initialized', {})
    didOpen(params.activePath)
  } catch (err) {
    stopping = true
    client.dispose()
    child.kill()
    const tail = stderrTail.trim()
    if (tail !== '') console.warn(`[engine] 语言服务 stderr（末尾 500 字）：${tail.slice(-500)}`)
    return { ok: false, reason: `语言服务初始化失败：${(err as Error).message}` }
  }

  const session: LspSession = {
    id: randomUUID(),
    dir: mirror.dir,

    async focus(path, content) {
      contents.set(path, content)
      if (openPath === path) {
        session.change(path, content)
        return
      }
      // 切走的那个文件落一次盘：它作为 #include 目标时 clangd 读的是磁盘
      const closing = openPath
      if (closing !== null) {
        await writeFile(join(mirror.dir, closing), contents.get(closing) ?? '', 'utf8')
        client.notify('textDocument/didClose', { textDocument: { uri: uriOf(closing) } })
      }
      didOpen(path)
    },

    change(path, content) {
      contents.set(path, content)
      if (openPath !== path) return
      const version = (versions.get(path) ?? 0) + 1
      versions.set(path, version)
      client.notify('textDocument/didChange', {
        textDocument: { uri: uriOf(path), version },
        contentChanges: [{ text: content }],
      })
    },

    async completion(path, position) {
      const result = await client.request(
        'textDocument/completion',
        { textDocument: { uri: uriOf(path) }, position: toLsp(position) },
        INTERACTIVE_TIMEOUT_MS,
      )
      const raw = result as { items?: unknown[] } | unknown[] | null
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : []
      return list.slice(0, 200).map((item) => toCompletionItem(item))
    },

    async hover(path, position) {
      const result = await client.request<{ contents?: unknown; range?: Parameters<typeof fromLspRange>[0] } | null>(
        'textDocument/hover',
        { textDocument: { uri: uriOf(path) }, position: toLsp(position) },
        INTERACTIVE_TIMEOUT_MS,
      )
      if (result === null || result === undefined) return undefined
      const text = hoverMarkdown(result.contents)
      if (text.trim() === '') return undefined
      return result.range === undefined ? { contents: text } : { contents: text, range: fromLspRange(result.range) }
    },

    async definition(path, position) {
      const result = await client.request<unknown>(
        'textDocument/definition',
        { textDocument: { uri: uriOf(path) }, position: toLsp(position) },
        INTERACTIVE_TIMEOUT_MS,
      )
      return firstDefinition(mirror.dir, result)
    },

    async stop() {
      if (stopping) return
      stopping = true
      try {
        await client.request('shutdown', null, 800)
      } catch {
        // 服务已经不在了，正常
      }
      client.notify('exit')
      await waitExit(child, 800)
      client.dispose()
      if (child.exitCode === null && !child.killed) child.kill()
    },
  }

  return { ok: true, session }
}

function toCompletionItem(item: unknown): LspCompletionItem {
  const raw = item as {
    label?: unknown
    detail?: string
    kind?: number
    insertText?: string
    textEdit?: { newText?: string }
  }
  const label =
    typeof raw.label === 'string'
      ? raw.label
      : typeof (raw.label as { label?: string } | undefined)?.label === 'string'
        ? String((raw.label as { label?: string }).label)
        : ''
  return {
    label,
    detail: raw.detail,
    kind: completionKind(raw.kind),
    insertText: raw.textEdit?.newText ?? raw.insertText,
  }
}

/** 定义跳转：只认本题文件；跳到标准库时给一个 `文件名:行` 的出处，界面只显示不打开 */
function firstDefinition(mirrorDir: string, result: unknown): LspDefinitionResult | undefined {
  const list = Array.isArray(result) ? result : result === null || result === undefined ? [] : [result]
  const first = list[0] as
    | { uri?: string; range?: { start: { line: number; character: number } }; targetUri?: string; targetSelectionRange?: { start: { line: number; character: number } }; targetRange?: { start: { line: number; character: number } } }
    | undefined
  if (first === undefined) return undefined

  const uri = first.uri ?? first.targetUri
  const start = first.targetSelectionRange?.start ?? first.range?.start ?? first.targetRange?.start
  if (uri === undefined || start === undefined) return undefined

  const rel = relativeOf(mirrorDir, uri)
  if (rel !== undefined) return { path: rel, position: fromLsp(start) }
  return { externalPath: `${basename(decodeUriPath(uri))}:${start.line + 1}` }
}

function decodeUriPath(uri: string): string {
  if (!uri.startsWith('file:')) return uri
  try {
    return decodeURIComponent(uri.replace(/^file:\/\/\/?/, ''))
  } catch {
    return uri
  }
}

function waitExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.removeListener('exit', done)
      resolve()
    }, timeoutMs)
    const done = (): void => {
      clearTimeout(timer)
      resolve()
    }
    child.once('exit', done)
  })
}
