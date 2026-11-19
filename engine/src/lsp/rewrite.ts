/**
 * 换算层：LSP 的口径 ⇄ 我们的契约口径。
 *
 * | 东西 | LSP | 我们（shared 的契约） |
 * |---|---|---|
 * | 行列 | 0 起 | **1 起**（与 DebugBreakpoint 一致） |
 * | 路径 | `file:///C:/...` 绝对 URI | **工作区相对路径**（正斜杠） |
 * | 悬停 | markdown / 字符串 / 数组三种形态 | 一份 markdown 字符串 |
 *
 * 这些都必须能单测：盘符大小写、反斜杠、`..` 越界、中文列宽，全是容易错的地方。
 */
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { LspPosition, LspRange } from '@hust-exam/shared'

/** 绝对路径 → `file://` URI（clangd 只认这个） */
export function fileUri(abs: string): string {
  return pathToFileURL(abs).href
}

/**
 * 语言的 URI（或绝对路径）→ **镜像内的相对路径**；在镜像外返回 undefined。
 *
 * 返回 undefined 不是错误：clangd 会为 `#include <stdio.h>` 报诊断，
 * 那些文件不在本题里，界面不该给它们划线。
 */
export function relativeOf(rootDir: string, uriOrPath: string): string | undefined {
  let fsPath: string
  try {
    fsPath = uriOrPath.startsWith('file:') ? fileURLToPath(uriOrPath) : uriOrPath
  } catch {
    return undefined
  }
  const root = resolve(rootDir)
  const rel = relative(root, resolve(fsPath))
  if (rel === '' || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return undefined
  return rel.split(sep).join('/')
}

/** 1 起 → 0 起 */
export function toLsp(position: LspPosition): { line: number; character: number } {
  return { line: Math.max(0, position.line - 1), character: Math.max(0, position.column - 1) }
}

/** 0 起 → 1 起 */
export function fromLsp(position: { line: number; character: number }): LspPosition {
  return { line: position.line + 1, column: position.character + 1 }
}

export function fromLspRange(range: { start: { line: number; character: number }; end: { line: number; character: number } }): LspRange {
  return { start: fromLsp(range.start), end: fromLsp(range.end) }
}

/**
 * 悬停内容 → markdown。
 *
 * LSP 允许三种形态（`string`、`{kind,value}`、`MarkedString[]`），
 * 而且 `MarkedString` 的 `{language,value}` 要自己包代码围栏。Monaco 直接渲染 markdown，
 * 所以这里只做"拼成一份"，不摊平成纯文本。
 */
export function hoverMarkdown(contents: unknown): string {
  if (typeof contents === 'string') return contents
  if (Array.isArray(contents)) {
    return contents
      .map((item) => hoverMarkdown(item))
      .filter((text) => text !== '')
      .join('\n\n')
  }
  if (contents !== null && typeof contents === 'object') {
    const item = contents as { kind?: string; value?: string; language?: string }
    if (typeof item.value === 'string') {
      return item.language === undefined ? item.value : `\`\`\`${item.language}\n${item.value}\n\`\`\``
    }
  }
  return ''
}

const COMPLETION_KINDS: Record<number, string> = {
  1: 'text',
  2: 'method',
  3: 'function',
  4: 'constructor',
  5: 'field',
  6: 'variable',
  7: 'class',
  8: 'interface',
  9: 'module',
  10: 'property',
  11: 'unit',
  12: 'value',
  13: 'enum',
  14: 'keyword',
  15: 'snippet',
  16: 'color',
  17: 'file',
  18: 'reference',
  19: 'folder',
  20: 'enumMember',
  21: 'constant',
  22: 'struct',
  23: 'event',
  24: 'operator',
  25: 'typeParameter',
}

/** LSP 的 CompletionItemKind 数字 → 我们的字符串（认不出当 text） */
export function completionKind(kind: number | undefined): string {
  if (kind === undefined) return 'text'
  return COMPLETION_KINDS[kind] ?? 'text'
}

/** LSP 的 DiagnosticSeverity（1..4）→ 我们的四档 */
export function diagnosticSeverity(severity: number | undefined): 'error' | 'warning' | 'info' | 'hint' {
  switch (severity) {
    case 1:
      return 'error'
    case 2:
      return 'warning'
    case 3:
      return 'info'
    default:
      return 'hint'
  }
}
