/**
 * Monaco 薄封装（ADR-053）。
 *
 * 只负责"看 / 改 / 粘贴"：不做补全、不连 LSP、不做多文件导航——老师在自己的 IDE 里写，
 * 这里只要能高亮、能改、能贴。主题与客户端一致（`hust-dark`，底色 #1e1e1e）。
 *
 * 为什么只在 `editor-ui` 里封一层、不抽共享包：客户端那份绑着 LSP 诊断与补全，
 * 能共用的只有 worker 配置和主题，抽包反而要动已经验过的客户端。
 */
import { useEffect, useRef } from 'react'
import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import { DIG_PLACEHOLDER } from './text-menu'

type MonacoEnvironmentShape = { getWorker(workerId: string, label: string): Worker }

// C / C++ / Python 都是 basic-languages，只需要通用 worker
;(self as unknown as { MonacoEnvironment: MonacoEnvironmentShape }).MonacoEnvironment = {
  getWorker(): Worker {
    return new EditorWorker()
  },
}

const THEME = 'editor-hust-dark'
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

export interface MonacoEditorProps {
  value: string
  language: string
  readOnly?: boolean
  /** 编辑区高度（px） */
  minHeight?: number
  /**
   * 右键菜单里多一项「挖空」（把选区替换成 `____`）。
   * 只给**题干里的展示代码块**：它只展示、不运行，挖空是纯排版；
   * 学生源码区 / 参考解不给——那些要真编译。
   */
  digBlank?: boolean
  onChange?: (value: string) => void
}

export function MonacoEditor({
  value,
  language,
  readOnly = false,
  minHeight = 150,
  digBlank = false,
  onChange,
}: MonacoEditorProps): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const changeRef = useRef(onChange)

  changeRef.current = onChange

  // 只创建一次；值 / 语言 / 只读由下面的 effect 同步，避免每次输入重建编辑器
  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    ensureTheme()
    const editor = monaco.editor.create(host, {
      value,
      language: monacoLanguage(language),
      theme: THEME,
      readOnly,
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 12.5,
      lineNumbers: 'on',
      scrollBeyondLastLine: false,
      wordWrap: 'on',
      renderLineHighlight: 'none',
      padding: { top: 8, bottom: 8 },
    })
    editorRef.current = editor
    const subscription = editor.onDidChangeModelContent(() => {
      changeRef.current?.(editor.getValue())
    })
    return () => {
      subscription.dispose()
      editor.dispose()
      editorRef.current = null
    }
    // 首次挂载用当时的 value；后续变化走同步 effect
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const editor = editorRef.current
    if (editor === null) return
    // 只在外部内容真的变了（切文件、载入草稿）时写回；普通输入时两者相等
    if (editor.getValue() !== value) editor.setValue(value)
  }, [value])

  useEffect(() => {
    const editor = editorRef.current
    if (editor === null) return
    const model = editor.getModel()
    if (model !== null && model.getLanguageId() !== monacoLanguage(language)) {
      monaco.editor.setModelLanguage(model, monacoLanguage(language))
    }
  }, [language])

  useEffect(() => {
    editorRef.current?.updateOptions({ readOnly })
  }, [readOnly])

  // 「挖空」：Monaco 自己的右键菜单里加一项（走 executeEdits，所以 Ctrl+Z 能撤回）
  useEffect(() => {
    const editor = editorRef.current
    if (editor === null || !digBlank) return
    const action = editor.addAction({
      id: 'hust.digBlank',
      label: '挖空（替换成 ____）',
      contextMenuGroupId: '1_modification',
      contextMenuOrder: 1.5,
      precondition: 'editorHasSelection',
      run: (instance) => {
        const selection = instance.getSelection()
        if (selection === null || selection.isEmpty()) return
        instance.pushUndoStop()
        instance.executeEdits('dig-blank', [
          { range: selection, text: DIG_PLACEHOLDER, forceMoveMarkers: true },
        ])
        instance.pushUndoStop()
        instance.focus()
      },
    })
    return () => action.dispose()
  }, [digBlank])

  return <div className="monaco-host" ref={hostRef} style={{ height: minHeight }} />
}
