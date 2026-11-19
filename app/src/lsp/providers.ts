/**
 * 语言智能的 provider：把 Monaco 的三个回调接到引擎的 RPC 上。
 *
 * 三条纪律：
 *  1. **认不出就返回空**：不是本题文件、没有会话、引擎报错——一律返回 null/undefined，
 *     让 Monaco 当作"没有这个能力"，不要抛、不要转圈（规格 §8 旁路）。
 *  2. **位置换算只在这里做**：Monaco 1 起，契约 1 起，引擎内部才用 0 起。
 *  3. **全局注册一次**：provider 按语言挂在 Monaco 上，会话由 `registry` 决定当前有没有。
 */
import type {
  LspCompletionItem,
  LspDefinitionResult,
  LspHoverResult,
} from '@hust-exam/shared'
import { Rpc } from '@hust-exam/shared'
import { monaco } from '../editor/monaco'
import { engine } from '../engine/client'
import { openDefinition } from './navigate'
import { activeLsp, lspCompletionEnabled, lspHintEnabled, pathOfUri } from './registry'

const KIND: Record<string, monaco.languages.CompletionItemKind> = {
  text: monaco.languages.CompletionItemKind.Text,
  method: monaco.languages.CompletionItemKind.Method,
  function: monaco.languages.CompletionItemKind.Function,
  constructor: monaco.languages.CompletionItemKind.Constructor,
  field: monaco.languages.CompletionItemKind.Field,
  variable: monaco.languages.CompletionItemKind.Variable,
  class: monaco.languages.CompletionItemKind.Class,
  interface: monaco.languages.CompletionItemKind.Interface,
  module: monaco.languages.CompletionItemKind.Module,
  property: monaco.languages.CompletionItemKind.Property,
  unit: monaco.languages.CompletionItemKind.Unit,
  value: monaco.languages.CompletionItemKind.Value,
  enum: monaco.languages.CompletionItemKind.Enum,
  keyword: monaco.languages.CompletionItemKind.Keyword,
  snippet: monaco.languages.CompletionItemKind.Snippet,
  file: monaco.languages.CompletionItemKind.File,
  reference: monaco.languages.CompletionItemKind.Reference,
  constant: monaco.languages.CompletionItemKind.Constant,
  struct: monaco.languages.CompletionItemKind.Struct,
  operator: monaco.languages.CompletionItemKind.Operator,
  typeParameter: monaco.languages.CompletionItemKind.TypeParameter,
}

/** 一次调用要用的上下文：会话 + 相对路径；任一缺失就返回 null */
function contextOf(model: monaco.editor.ITextModel): { sessionId: string; path: string } | null {
  const session = activeLsp()
  if (session === null) return null
  const path = pathOfUri(model.uri.toString())
  if (path === null) return null
  return { sessionId: session.sessionId, path }
}

const PROVIDER_LANGUAGES = ['c', 'cpp', 'python'] as const

let registered = false

/** 注册三个 provider；重复调用无害 */
export function registerLspProviders(): void {
  if (registered) return
  registered = true

  for (const language of PROVIDER_LANGUAGES) {
    monaco.languages.registerCompletionItemProvider(language, {
      triggerCharacters: ['.', '>', ':', '_'],
      async provideCompletionItems(model, position) {
        if (!lspCompletionEnabled()) return null
        const context = contextOf(model)
        if (context === null) return null
        try {
          const result = await engine.call<{ items: LspCompletionItem[] }>(Rpc.lspCompletion, {
            ...context,
            position: { line: position.lineNumber, column: position.column },
          })
          if (result.items.length === 0) return null
          const word = model.getWordUntilPosition(position)
          const range = new monaco.Range(
            position.lineNumber,
            word.startColumn,
            position.lineNumber,
            word.endColumn,
          )
          return {
            suggestions: result.items.map((item) => ({
              label: item.label,
              detail: item.detail,
              kind: KIND[item.kind ?? 'text'] ?? monaco.languages.CompletionItemKind.Text,
              insertText: item.insertText ?? item.label,
              range,
            })),
          }
        } catch {
          // 语言服务是旁路：请求失败就当没有补全
          return null
        }
      },
    })

    monaco.languages.registerHoverProvider(language, {
      async provideHover(model, position) {
        if (!lspHintEnabled()) return null
        const context = contextOf(model)
        if (context === null) return null
        try {
          const result = await engine.call<Partial<LspHoverResult>>(Rpc.lspHover, {
            ...context,
            position: { line: position.lineNumber, column: position.column },
          })
          if (result.contents === undefined || result.contents.trim() === '') return null
          const range =
            result.range === undefined
              ? undefined
              : new monaco.Range(
                  result.range.start.line,
                  result.range.start.column,
                  result.range.end.line,
                  result.range.end.column,
                )
          return { contents: [{ value: result.contents }], range }
        } catch {
          return null
        }
      },
    })

    monaco.languages.registerDefinitionProvider(language, {
      async provideDefinition(model, position) {
        if (!lspHintEnabled()) return null
        const context = contextOf(model)
        if (context === null) return null
        try {
          const result = await engine.call<LspDefinitionResult>(Rpc.lspDefinition, {
            ...context,
            position: { line: position.lineNumber, column: position.column },
          })
          // 跳到本题之外（标准库头）不打开：界面只认这道题的文件（规格 §3 的范围约定）
          if (result.path === undefined || result.position === undefined) return null
          // 跨文件的跳转由工作台做（独立 Monaco 没有"打开另一个文件"的服务），
          // 所以这里一律返回 null，避免它自己也试一次
          openDefinition(result.path, result.position.line, result.position.column)
          return null
        } catch {
          return null
        }
      },
    })
  }
}
