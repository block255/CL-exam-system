/**
 * 当前语言智能会话的登记簿。
 *
 * Monaco 的 provider 是**全局注册**的（按语言 id），而会话是"一题一个"，
 * 所以中间需要一张小表：模型 URI → 这道题的哪个文件。
 *
 * URI 的形态由 `EditorPane` 决定：`inmemory://exam/<subId>/<path>`。
 * 这里只认这一种——认不出就返回 null，provider 据此什么都不提供。
 */
export interface ActiveLsp {
  sessionId: string
  /** 小问 id：模型 URI 里的那一段 */
  subId: string
  /** 这道题的文件名清单（只在这些文件上提供语言智能） */
  paths: string[]
}

let active: ActiveLsp | null = null

export function setActiveLsp(next: ActiveLsp | null): void {
  active = next
}

export function activeLsp(): ActiveLsp | null {
  return active
}

/** 模型 URI → 工作区相对路径；不属于当前会话就 null */
export function pathOfUri(uri: string): string | null {
  const current = active
  if (current === null) return null
  const prefix = `inmemory://exam/${current.subId}/`
  if (!uri.startsWith(prefix)) return null
  let path: string
  try {
    path = decodeURIComponent(uri.slice(prefix.length))
  } catch {
    return null
  }
  return current.paths.includes(path) ? path : null
}

/** 工作区相对路径 → 模型 URI（`monaco.Uri.parse` 能直接吃） */
export function uriOfPath(path: string): string | null {
  const current = active
  if (current === null) return null
  return `inmemory://exam/${current.subId}/${path}`
}

/** 文件 → Monaco 语言 id（只用于把 provider 挂到对应语言上） */
export function monacoIdOf(path: string): string {
  const dot = path.lastIndexOf('.')
  const ext = dot >= 0 ? path.slice(dot).toLowerCase() : ''
  if (ext === '.c' || ext === '.h') return 'c'
  if (ext === '.cpp' || ext === '.cc' || ext === '.cxx' || ext === '.hpp') return 'cpp'
  if (ext === '.py') return 'python'
  return 'plaintext'
}

/**
 * 语言智能的能力开关（由工作台按生效策略写入）。
 *
 * provider 是模块级注册的回调，读不到 React context，所以策略值落在这里：
 * - hint 关 → 连服务都不起（补全/悬停/跳转/诊断全没有）
 * - completion 关 → 只关补全，其余按 hint
 */
let hintsEnabled = true
let completionOn = true

export function setLspPolicy(hint: boolean, completion: boolean): void {
  hintsEnabled = hint
  completionOn = hint && completion
}

export function lspHintEnabled(): boolean {
  return hintsEnabled
}

export function lspCompletionEnabled(): boolean {
  return hintsEnabled && completionOn
}