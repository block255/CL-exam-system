/**
 * Monaco 只读视图（判题器）。
 *
 * 只负责"看"：语法高亮、行号、编译诊断波浪线。**不可编辑**——学生交上来的就是原文。
 * 做法照 `editor-ui/src/MonacoEditor.tsx`（同一套主题与 worker 配置），但：
 *  - 只读、不接 LSP、不做多文件导航；
 *  - 右键**保留 Monaco 自己的菜单**：它的选区是自绘的，Electron 的 `selectionText` 是空的，
 *    壳那份菜单在代码区根本触发不了；而 Monaco 选区时 `isEditable` 为假，壳的菜单也不会冒出来，
 *    所以两者天然互斥、不会出现两个菜单；
 *  - 诊断来自判题记录里的 `detail.compile.diagnostics`（最多 20 条，定位不到行号的不画）。
 */
import { useEffect, useRef, type JSX } from 'react'
import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import type { BuildDiagnostic } from '@hust-exam/shared'

type MonacoEnvironmentShape = { getWorker(workerId: string, label: string): Worker }

// C / C++ / Python 都是 basic-languages，只需要通用 worker
;(self as unknown as { MonacoEnvironment: MonacoEnvironmentShape }).MonacoEnvironment = {
  getWorker(): Worker {
    return new EditorWorker()
  },
}

const THEME = 'grader-hust-dark'
let themeReady = false

function ensureTheme(): void {
  if (themeReady) return
  themeReady = true
  monaco.editor.defineTheme(THEME, {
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

const LANGUAGE: Record<string, string> = {
  c: 'c',
  cpp: 'cpp',
  'c++': 'cpp',
  cc: 'cpp',
  python: 'python',
  py: 'python',
}

export function monacoLanguage(language: string): string {
  return LANGUAGE[language.toLowerCase()] ?? 'plaintext'
}

const SEVERITY: Record<BuildDiagnostic['severity'], monaco.MarkerSeverity> = {
  error: monaco.MarkerSeverity.Error,
  warning: monaco.MarkerSeverity.Warning,
  note: monaco.MarkerSeverity.Info,
}

export interface MonacoViewProps {
  value: string
  language: string
  /** 高度（px）：调用方按行数算，避免把中栏撑得太长 */
  height: number
  /** 只画**当前文件**的诊断；定位不到行号的由调用方过滤掉 */
  markers: BuildDiagnostic[]
}

export function MonacoView({ value, language, height, markers }: MonacoViewProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)

  // 只创建一次；内容/语言/诊断由下面的 effect 同步，切文件不重建编辑器
  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    ensureTheme()
    const editor = monaco.editor.create(host, {
      value,
      language: monacoLanguage(language),
      theme: THEME,
      readOnly: true,
      domReadOnly: true,
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 13,
      lineNumbers: 'on',
      scrollBeyondLastLine: false,
      wordWrap: 'off',
      renderLineHighlight: 'none',
      // 只读编辑器默认**不画**诊断（默认值 'editable'）；这里必须显式打开波浪线
      renderValidationDecorations: 'on',
      padding: { top: 8, bottom: 8 },
    })
    editorRef.current = editor
    return () => {
      editor.dispose()
      editorRef.current = null
    }
    // 首次挂载用当时的 value；后续变化走同步 effect
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const editor = editorRef.current
    if (editor === null) return
    if (editor.getValue() !== value) editor.setValue(value)
  }, [value])

  useEffect(() => {
    const model = editorRef.current?.getModel()
    if (model === null || model === undefined) return
    if (model.getLanguageId() !== monacoLanguage(language)) monaco.editor.setModelLanguage(model, monacoLanguage(language))
  }, [language])

  useEffect(() => {
    const model = editorRef.current?.getModel()
    if (model === null || model === undefined) return
    monaco.editor.setModelMarkers(
      model,
      'grader',
      markers.map((item) => ({
        startLineNumber: Math.max(1, item.line),
        startColumn: Math.max(1, item.column),
        endLineNumber: Math.max(1, item.line),
        endColumn: Math.max(1, item.column) + 1,
        message: item.message,
        severity: SEVERITY[item.severity],
      })),
    )
  }, [markers])

  return <div className="monaco-host" ref={hostRef} style={{ height }} />
}
