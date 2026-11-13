/** 编辑器区：标签页 + Monaco + 运行条 + 底部面板 */
import { useEffect, useRef, useState } from 'react'
import type { BuildDiagnostic, CodeAnswer, SubQuestion } from '@hust-exam/shared'
import { ensureTheme, languageFromPath, monaco, THEME_NAME } from '../editor/monaco'
import type { RunPhase } from '../engine/useRun'

/** 给外部（问题列表、快捷键）用的编辑器能力 */
export interface EditorApi {  /** 跳到某个文件的某一行（顺带切模型） */
  goto(path: string, line: number, column: number): void
  /** 把编译诊断画成波浪线 */
  setMarkers(diagnostics: BuildDiagnostic[]): void
  /**
   * 读当前模型的内容。交卷前用它消掉"最后一个字符 vs 点击"那一拍的竞态。
   * 没有打开的模型时返回 null。
   */
  getActive(): { path: string; content: string } | null
}

/** 标签条的两组文件：工作区（可编辑）/ 源文件（题目提供，只读） */
export type FileMode = 'workspace' | 'original'

export interface EditorPaneProps {
  sub: SubQuestion
  answer: CodeAnswer
  files: Record<string, string>
  activePath: string | undefined
  runPhase: RunPhase
  hasPresets: boolean
  /** 由父组件持有：面板里的"编译问题"要能跳转 */
  apiRef: React.MutableRefObject<EditorApi | null>
  /** 底部面板（由父组件渲染后塞进来，保持布局在编辑器列内） */
  panel: React.ReactNode
  /** 题目下发的只读文件名：不能改、不能改名删除，提交时照样打包 */
  readonlyPaths: ReadonlySet<string>
  /** 标签条当前显示哪一组：工作区（可编辑）还是源文件（只读） */
  fileMode: FileMode
  onToggleFileMode: () => void
  onChange: (path: string, content: string) => void
  onActivateFile: (path: string) => void
  onCreateFile: () => void
  onRenameFile: (path: string, next: string) => void
  onDeleteFile: (path: string) => void
  /** 让左栏切到文件列表 */
  onOpenFileList: () => void
  onCursor: (line: number, column: number) => void
  onRestoreFile: () => void
  onResetQuestion: () => void
  /** 手动保存（顶栏按钮与 Ctrl+S 共用） */
  onSave: () => void
  onRunPreset: () => void
  onRunCustom: () => void
  onStop: () => void
}

function markerSeverity(severity: BuildDiagnostic['severity']): monaco.MarkerSeverity {
  if (severity === 'error') return monaco.MarkerSeverity.Error
  if (severity === 'warning') return monaco.MarkerSeverity.Warning
  return monaco.MarkerSeverity.Info
}

export default function EditorPane({
  sub,
  answer,
  files,
  activePath,
  runPhase,
  hasPresets,
  apiRef,
  panel,
  readonlyPaths,
  fileMode,
  onToggleFileMode,
  onChange,
  onActivateFile,
  onCreateFile,
  onRenameFile,
  onDeleteFile,
  onOpenFileList,
  onCursor,
  onRestoreFile,
  onResetQuestion,
  onSave,
  onRunPreset,
  onRunCustom,
  onStop,
}: EditorPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const currentPathRef = useRef<string | undefined>(activePath)
  const suppressRef = useRef(false)
  const onChangeRef = useRef(onChange)
  const onCursorRef = useRef(onCursor)
  const onSaveRef = useRef(onSave)
  const onActivateFileRef = useRef(onActivateFile)
  const filesRef = useRef(files)
  const subIdRef = useRef(sub.id)
  /** 当前打开的是不是只读文件：只读时不能把内容写回状态 */
  const readonlyActiveRef = useRef(false)
  const readonlyPathsRef = useRef(readonlyPaths)

  readonlyPathsRef.current = readonlyPaths
  readonlyActiveRef.current = activePath !== undefined && readonlyPaths.has(activePath)

  onChangeRef.current = onChange
  onCursorRef.current = onCursor
  onSaveRef.current = onSave
  onActivateFileRef.current = onActivateFile
  filesRef.current = files
  subIdRef.current = sub.id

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
      if (readonlyActiveRef.current) return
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

  // 对外的能力（每次渲染重建，闭包里始终是最新的 files）
  apiRef.current = {
    goto(path: string, line: number, column: number) {
      const editor = editorRef.current
      if (!editor) return
      const sid = subIdRef.current
      const uri = monaco.Uri.parse(`inmemory://exam/${sid}/${path}`)
      let model = monaco.editor.getModel(uri)
      if (!model) model = monaco.editor.createModel(filesRef.current[path] ?? '', languageFromPath(path), uri)
      if (editor.getModel() !== model) {
        suppressRef.current = true
        editor.setModel(model)
        suppressRef.current = false
      }
      currentPathRef.current = path
      editor.setPosition({ lineNumber: Math.max(1, line), column: Math.max(1, column) })
      editor.revealPositionInCenter({ lineNumber: Math.max(1, line), column: Math.max(1, column) })
      editor.focus()
      onActivateFileRef.current(path)
    },
    getActive() {
      const editor = editorRef.current
      const path = currentPathRef.current
      const model = editor?.getModel()
      if (!path || !model) return null
      return { path, content: model.getValue() }
    },
    setMarkers(diagnostics: BuildDiagnostic[]) {
      const sid = subIdRef.current
      const byFile = new Map<string, BuildDiagnostic[]>()
      for (const item of diagnostics) {
        const list = byFile.get(item.file) ?? []
        list.push(item)
        byFile.set(item.file, list)
      }
      for (const path of Object.keys(filesRef.current)) {
        const uri = monaco.Uri.parse(`inmemory://exam/${sid}/${path}`)
        const model = monaco.editor.getModel(uri)
        if (!model) continue
        const list = byFile.get(path) ?? []
        monaco.editor.setModelMarkers(
          model,
          'exam-build',
          list
            .filter((item) => item.line > 0)
            .map((item) => ({
              severity: markerSeverity(item.severity),
              message: item.message,
              startLineNumber: item.line,
              startColumn: Math.max(1, item.column),
              endLineNumber: item.line,
              endColumn: Math.max(1, item.column) + 1,
            })),
        )
      }
    },
  }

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
    // 只读文件：能点、能选、能复制，但改不了
    editor.updateOptions({ readOnly: readonlyPathsRef.current.has(activePath) })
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

  const allPaths = Object.keys(files)
  const paths = allPaths.filter((path) =>
    fileMode === 'original' ? readonlyPaths.has(path) : !readonlyPaths.has(path),
  )
  const busy = runPhase !== 'idle'

  const [editing, setEditing] = useState<{ path: string; value: string } | null>(null)
  const [menu, setMenu] = useState<{ path: string; x: number; y: number; confirm: boolean } | null>(null)
  const cancelledRef = useRef(false)

  const commitRename = () => {
    if (editing === null) return
    const next = editing.value.trim()
    setEditing(null)
    if (cancelledRef.current) {
      cancelledRef.current = false
      return
    }
    if (next === '' || next === editing.path) return
    if (/[\\/\s]/.test(next)) return
    if (files[next] !== undefined) return
    onRenameFile(editing.path, next)
  }

  const copyCode = (path: string) => {
    void navigator.clipboard.writeText(files[path] ?? '')
  }

  return (
    <section className="wb-editor">
      <div className="wb-editor-tabs">
        <button
          type="button"
          className={`wb-fileswitch${fileMode === 'original' ? ' is-original' : ''}`}
          onClick={onToggleFileMode}
          title="点一下切换：工作区文件（可编辑）↔ 题目提供的源文件（只读）"
        >
          ⇄ {fileMode === 'original' ? '源文件 🔒' : '工作区'}
        </button>
        <div className="wb-tabs-list">
          {paths.map((path) => {
            if (editing !== null && editing.path === path) {
              return (
                <span key={path} className="wb-tab is-editing">
                  <input
                    className="wb-tab-input"
                    value={editing.value}
                    autoFocus
                    onChange={(event) => setEditing({ path, value: event.target.value })}
                    onBlur={commitRename}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        commitRename()
                      }
                      if (event.key === 'Escape') {
                        event.preventDefault()
                        cancelledRef.current = true
                        setEditing(null)
                      }
                    }}
                  />
                </span>
              )
            }
            const locked = readonlyPaths.has(path)
            return (
              <button
                key={path}
                type="button"
                className={`wb-tab${path === activePath ? ' is-active' : ''}`}
                onClick={() => onActivateFile(path)}
                onDoubleClick={() => {
                  if (!locked) setEditing({ path, value: path })
                }}
                onContextMenu={(event) => {
                  event.preventDefault()
                  setMenu({ path, x: event.clientX, y: event.clientY, confirm: false })
                }}
              >
                {path}
              </button>
            )
          })}
          {fileMode === 'workspace' && (
            <button type="button" className="wb-tab wb-tab-add" onClick={onCreateFile} title="新建文件">
              ＋
            </button>
          )}
          {paths.length === 0 && (
            <span className="wb-tabs-empty">
              {fileMode === 'original' ? '本题没有提供只读源文件' : '本题没有文件'}
            </span>
          )}
        </div>
        <div className="wb-editor-actions">
          <button type="button" className="wb-ghost" onClick={onOpenFileList} title="在左栏查看文件列表（题目提供的源文件也在那一组）">
            📁 文件（左侧栏）
          </button>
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

      {menu !== null && (
        <div
          className="wb-menu-mask"
          onClick={() => setMenu(null)}
          onContextMenu={(event) => {
            event.preventDefault()
            setMenu(null)
          }}
        >
          <div
            className="wb-menu"
            style={{ left: Math.min(menu.x, window.innerWidth - 190), top: Math.min(menu.y, window.innerHeight - 150) }}
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              className="wb-menu-item"
              onClick={() => {
                copyCode(menu.path)
                setMenu(null)
              }}
            >
              复制代码
            </button>
            {!readonlyPaths.has(menu.path) && (
              <>
                <button
                  type="button"
                  className="wb-menu-item"
                  onClick={() => {
                    setEditing({ path: menu.path, value: menu.path })
                    setMenu(null)
                  }}
                >
                  重命名
                </button>
                {menu.confirm ? (
                  <button
                    type="button"
                    className="wb-menu-item is-danger"
                    onClick={() => {
                      onDeleteFile(menu.path)
                      setMenu(null)
                    }}
                  >
                    确认删除「{menu.path}」
                  </button>
                ) : (
                  <button
                    type="button"
                    className="wb-menu-item is-danger"
                    onClick={() => setMenu({ ...menu, confirm: true })}
                  >
                    删除…
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}

      <div ref={hostRef} className="wb-editor-host" />

      <div className="wb-runbar">
        <span className="wb-run-label">运行测试</span>
        <button
          type="button"
          className="wb-run"
          onClick={onRunPreset}
          disabled={busy || !hasPresets}
          title={hasPresets ? '跑本题附带的预设用例，只给差异提示' : '本题没有预设用例'}
        >
          ▶ 预设
        </button>
        <button type="button" className="wb-run" onClick={onRunCustom} disabled={busy} title="用你输入的 stdin 跑一次，只看输出">
          ▶ 自定义 <kbd>Ctrl+Alt+N</kbd>
        </button>
        <button type="button" className="wb-run wb-run-stop" onClick={onStop} disabled={!busy}>
          ■ 停止
        </button>
        {busy && <span className="wb-run-hint">{runPhase === 'building' ? '编译中…' : '运行中…'}</span>}
      </div>

      {panel}
    </section>
  )
}
