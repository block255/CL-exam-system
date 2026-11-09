/**
 * Monaco 初始化：worker 环境 + 主题。
 *
 * Vite 下 worker 用 `?worker` 后缀导入；MonacoEnvironment 决定每种语言用哪个 worker。
 * 必须在**任何** Monaco 使用之前执行 —— 本模块由 main.tsx 最先导入。
 */
import * as monaco from 'monaco-editor'
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker'
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker'
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker'
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker'

type MonacoEnv = { getWorker(workerId: string, label: string): Worker }

;(globalThis as unknown as { MonacoEnvironment: MonacoEnv }).MonacoEnvironment = {
  getWorker(_workerId: string, label: string): Worker {
    if (label === 'json') return new jsonWorker()
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker()
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker()
    if (label === 'typescript' || label === 'javascript') return new tsWorker()
    // C / C++ / Python 等 basic-languages 只需要通用 worker
    return new editorWorker()
  },
}

export { monaco }

/** 主题名（底色与 VS Code Dark+ 一致）。 */
export const THEME_NAME = 'hust-dark'

let registered = false

/** 注册主题；幂等，重复调用无害。 */
export function ensureTheme(): void {
  if (registered) return
  registered = true
  monaco.editor.defineTheme(THEME_NAME, {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#1e1e1e',
      'editor.lineHighlightBackground': '#2a2d2e',
      'editorLineNumber.foreground': '#858585',
      'editorCursor.foreground': '#aeafad',
      'editor.selectionBackground': '#264f78',
      'editorIndentGuide.background1': '#404040',
    },
  })
}

/** 试卷里的语言 id → Monaco 语言 id。 */
export function monacoLanguageOf(language: string): string {
  const map: Record<string, string> = {
    c: 'c',
    cpp: 'cpp',
    'c++': 'cpp',
    python: 'python',
    py: 'python',
  }
  return map[language.toLowerCase()] ?? 'plaintext'
}

/** 文件路径 → Monaco 语言 id。 */
export function languageFromPath(path: string): string {
  const dot = path.lastIndexOf('.')
  const ext = dot >= 0 ? path.slice(dot).toLowerCase() : ''
  const map: Record<string, string> = {
    '.c': 'c',
    '.h': 'c',
    '.cpp': 'cpp',
    '.cc': 'cpp',
    '.cxx': 'cpp',
    '.hpp': 'cpp',
    '.py': 'python',
  }
  return map[ext] ?? 'plaintext'
}
