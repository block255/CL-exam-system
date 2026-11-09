/** 编辑器区：标签页 + Monaco + 工具栏 */
import { useEffect, useRef } from 'react'
import type { CodeAnswer, SubQuestion } from '@hust-exam/shared'
import { ensureTheme, languageFromPath, monaco, THEME_NAME } from '../editor/monaco'

export interface EditorPaneProps {
  sub: SubQuestion
  answer: CodeAnswer
  files: Record<string, string>
  activePath: string | undefined
  onChange: (path: string, content: string) => void
  onActivateFile: (path: string) => void
  onCursor: (line: number, column: number) => void
  onRestoreFile: () => void
  onResetQuestion: () => void
  /** 手动保存（顶栏按钮与 Ctrl+S 共用） */
  onSave: () => void
}

export default function EditorPane({
  sub,
  answer,
  files,
  activePath,
  onChange,
  onActivateFile,
  onCursor,
  onRestoreFile,
  onResetQuestion,
  onSave,
}: EditorPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const currentPathRef = useRef<string | undefined>(activePath)
  const suppressRef = useRef(false)
  const onChangeRef = useRef(onChange)
  const onCursorRef = useRef(onCursor)
  const onSaveRef = useRef(onSave)

  onChangeRef.current = onChange
  onCursorRef.current = onCursor
  onSaveRef.current = onSave

  // 创建编辑器（只一次）
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    ensureTheme()

    const editor = monaco.editor.create(host, {
      theme: THEME_NAME,
      value: '',
      language: 'plaintext',
      fontSize: 14,
      lineHeight: 22,
      fontFamily: "'Cascadia Code', Consolas, 'Courier New', monospace",
      tabSize: 4,
      insertSpaces: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      automaticLayout: true,
      renderLineHighlight: 'line',
      smoothScrolling: true,
      padding: { top: 8, bottom: 8 },
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
    })
    editorRef.current = editor

    const contentSub = editor.onDidChangeModelContent(() => {
      if (suppressRef.current) return
      const path = currentPathRef.current
      if (!path) return
      onChangeRef.current(path, editor.getValue())
    })

    const cursorSub = editor.onDidChangeCursorPosition((e) => {
      onCursorRef.current(e.position.lineNumber, e.position.column)
    })

    // Ctrl/Cmd+S：编辑器内保留 VS Code 习惯，触发"手动保存"
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      onSaveRef.current()
    })

    return () => {
      contentSub.dispose()
      cursorSub.dispose()
      editor.dispose()
      editorRef.current = null
    }
  }, [])

  // 切换文件：建/取 model 并挂上去
  useEffect(() => {
    const editor = editorRef.current
    if (!editor || !activePath) return
    currentPathRef.current = activePath

    const uri = monaco.Uri.parse(`inmemory://exam/${sub.id}/${activePath}`)
    let model = monaco.editor.getModel(uri)
    if (!model) {
      model = monaco.editor.createModel(files[activePath] ?? '', languageFromPath(activePath), uri)
    }
    if (editor.getModel() !== model) {
      suppressRef.current = true
      editor.setModel(model)
      suppressRef.current = false
    }
  }, [sub.id, activePath, files])

  // 外部内容变化（恢复初始代码等）同步进 model
  useEffect(() => {
    for (const [path, content] of Object.entries(files)) {
      const uri = monaco.Uri.parse(`inmemory://exam/${sub.id}/${path}`)
      const model = monaco.editor.getModel(uri)
      if (model && model.getValue() !== content) {
        suppressRef.current = true
        model.setValue(content)
        suppressRef.current = false
      }
    }
  }, [sub.id, files])

  // 切题时把焦点交给编辑器
  useEffect(() => {
    editorRef.current?.focus()
  }, [sub.id])

  const paths = Object.keys(files)

  return (
    <section className="wb-editor">
      <div className="wb-editor-tabs">
        <div className="wb-tabs-list">
          {paths.map((path) => (
            <button
              key={path}
              type="button"
              className={`wb-tab${path === activePath ? ' is-active' : ''}`}
              onClick={() => onActivateFile(path)}
            >
              {path}
            </button>
          ))}
        </div>
        <div className="wb-editor-actions">
          <button type="button" className="wb-ghost" onClick={onRestoreFile} title="把当前文件还原成题目下发的版本">
            恢复此文件
          </button>
          <button type="button" className="wb-ghost" onClick={onResetQuestion} title="整道题回到开考时的初始状态">
            重置本题
          </button>
          <span className="wb-lang-badge" title="语言由试卷指定，作答时不可更改">
            {answer.language.toUpperCase()}
          </span>
        </div>
      </div>

      <div ref={hostRef} className="wb-editor-host" />

      <div className="wb-runbar">
        <button type="button" className="wb-run" disabled title="接入引擎后可用">
          ▶ 运行测试（预设）
        </button>
        <button type="button" className="wb-run" disabled title="接入引擎后可用">
          ▶ 运行测试（自定义）
          <kbd>Ctrl+Alt+N</kbd>
        </button>
        <button type="button" className="wb-run wb-run-stop" disabled title="接入引擎后可用">
          ■ 停止
        </button>
        <span className="wb-run-hint">运行测试将在接入引擎后可用</span>
      </div>
    </section>
  )
}
