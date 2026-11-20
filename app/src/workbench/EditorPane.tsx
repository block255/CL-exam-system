/** 编辑器区：标签页 + Monaco + 运行条 + 底部面板 */
import { useEffect, useRef, useState } from 'react'
import type { BuildDiagnostic, CodeAnswer, SubQuestion } from '@hust-exam/shared'
import { ensureTheme, languageFromPath, monaco, THEME_NAME } from '../editor/monaco'
import { usePolicy } from '../policy/policy'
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
  /** 断点表：相对文件名 → 行号（1 起） */
  breakpoints: Record<string, number[]>
  /**
   * 只有草稿抽屉才给：点它 = 收起抽屉（等同离开编辑器：停运行 / 调试 / 语言服务，
   * 工作区与存档保留）。不传就是普通编程题，没有这个按钮。
   */
  onCloseDrawer?: () => void
  /** 点左侧灰槽切换断点（只读文件不给下） */
  onToggleBreakpoint: (path: string, line: number) => void
  /** 程序停在哪；null = 没停 */
  currentLine: { path: string; line: number } | null
  /** 调试会话开着：工具条换成调试那套（和运行测试互斥） */
  debugging: boolean
  /** 停在某处（可单步）；false = 程序在跑 */
  paused: boolean
  onDebugStart: () => void
  onDebugContinue: () => void
  onDebugStepOver: () => void
  onDebugStepInto: () => void
  onDebugStepOut: () => void
  onDebugStop: () => void
  /** 调试启动/单步失败的原因；显示在「运行测试」那一条上，别让失败静默 */
  debugMessage?: string | null
  /** 所在区段已被 gate 锁定：能看、不能改、不许下断点 */
  locked: boolean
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
  onCloseDrawer,
  onSave,
  onRunPreset,
  onRunCustom,
  onStop,
  breakpoints,
  onToggleBreakpoint,
  currentLine,
  debugging,
  paused,
  onDebugStart,
  onDebugContinue,
  onDebugStepOver,
  onDebugStepInto,
  onDebugStepOut,
  onDebugStop,
  debugMessage,
  locked,
}: EditorPaneProps) {
  const { policy } = usePolicy()
  // 语言白名单（`policy.languages`）：试卷指定的语言不在名单里 → 这门题整组不可用
  const langAllowed = policy.languages.includes(answer.language)
  const canCompile = policy.compile && langAllowed
  const lockedRef = useRef(locked)
  lockedRef.current = locked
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

  /** 断点红点与"当前执行行"两组装饰；集合复用，只换内容 */
  const bpCollectionRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null)
  const onToggleBreakpointRef = useRef(onToggleBreakpoint)
  onToggleBreakpointRef.current = onToggleBreakpoint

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
      // 断点画在左侧灰槽里（和 VS Code 同一个位置）
      glyphMargin: true,
      smoothScrolling: true,
      padding: { top: 8, bottom: 8 },
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
      // **关掉 Monaco 自带的词法补全**：它会把当前文件里出现过的词当候选，
      // 于是 `completion: false` 只关掉 LSP 那一半、弹窗照样出现（`语言智能.md` §9）。
      // 补全只有一条来源：语言服务；服务没起或策略关了，就是没有补全。
      wordBasedSuggestions: 'off',
    })
    editorRef.current = editor

    bpCollectionRef.current = editor.createDecorationsCollection()

    // 点左侧灰槽 = 切换断点（只读文件是题目下发的，改不了，也就没有断点的意义）
    const mouseSub = editor.onMouseDown((event) => {
      if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return
      const line = event.target.position?.lineNumber
      const path = currentPathRef.current
      if (line === undefined || path === undefined) return
      if (readonlyPathsRef.current.has(path)) return
      // 锁定的段不给下断点：断点等于"接着改代码"的入口
      if (lockedRef.current) return
      onToggleBreakpointRef.current(path, line)
    })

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
      mouseSub.dispose()
      contentSub.dispose()
      cursorSub.dispose()
      bpCollectionRef.current = null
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
    editor.updateOptions({ readOnly: readonlyPathsRef.current.has(activePath) || lockedRef.current })

    // 装饰集合绑的是当时那个模型：切文件后必须重建，否则 set 了也不显示
    bpCollectionRef.current = editor.createDecorationsCollection()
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

  // 断点红点：只画当前打开的那份文件（切文件、改断点都要重画）
  useEffect(() => {
    const collection = bpCollectionRef.current
    if (collection === null) return
    const lines = activePath === undefined ? [] : (breakpoints[activePath] ?? [])
    collection.set(
      lines.map((line) => ({
        range: new monaco.Range(line, 1, line, 1),
        options: { isWholeLine: false, glyphMarginClassName: 'wb-bp-glyph' },
      })),
    )
  }, [breakpoints, activePath, sub.id])

  // 当前执行行：把光标摆过去 + 让它露出视口。
  //
  // 试过 decoration（className / linesDecorationsClassName），Monaco 就是不给渲染——
  // 断点那组同样的写法却能显示。与其继续猜，不如用编辑器自己的"当前行"高亮：
  // 光标在哪，那一行就有底色和行号高亮，行为还和 VS Code 调试一致。
  useEffect(() => {
    const editor = editorRef.current
    if (editor === null) return
    if (currentLine === null || currentLine.path !== activePath) return
    const line = Math.max(1, currentLine.line)
    editor.setPosition({ lineNumber: line, column: 1 })
    editor.revealLineInCenterIfOutsideViewport(line)
  }, [currentLine, activePath])

  // 切题时把焦点交给编辑器
  useEffect(() => {
    editorRef.current?.focus()
  }, [sub.id])

  const allPaths = Object.keys(files)
  const paths = allPaths.filter((path) =>
    fileMode === 'original' ? readonlyPaths.has(path) : !readonlyPaths.has(path),
  )
  const busy = runPhase !== 'idle' || debugging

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
    <section className={`wb-editor${locked ? ' is-locked' : ''}`}>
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
          {onCloseDrawer !== undefined && (
            <button
              type="button"
              className="wb-ghost"
              onClick={onCloseDrawer}
              title="收起抽屉：停掉运行 / 调试 / 语言服务，写的东西留在本机（不进交卷包）"
            >
              ✕ 收起抽屉
            </button>
          )}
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

      {debugging ? (
        <div className="wb-runbar is-debug">
          <span className="wb-run-label">调试</span>
          <button type="button" className="wb-run" onClick={onDebugContinue} disabled={!paused} title="继续（F5）">
            ▶ 继续
          </button>
          <button type="button" className="wb-run" onClick={onDebugStepOver} disabled={!paused} title="单步跳过（F10）">
            ⤵ 跳过
          </button>
          <button type="button" className="wb-run" onClick={onDebugStepInto} disabled={!paused} title="单步进入（F11）">
            ↳ 进入
          </button>
          <button type="button" className="wb-run" onClick={onDebugStepOut} disabled={!paused} title="单步跳出（Shift+F11）">
            ↰ 跳出
          </button>
          <button type="button" className="wb-run wb-run-stop" onClick={onDebugStop} title="停止调试（Shift+F5）">
            ■ 停止
          </button>
          <span className="wb-run-hint">
            {paused && currentLine !== null ? `${currentLine.path}:${currentLine.line}` : '调试中…'}
          </span>
        </div>
      ) : (
        <div className="wb-runbar">
          <span className="wb-run-label">运行测试</span>
          <button
            type="button"
            className="wb-run"
            onClick={onRunPreset}
            disabled={busy || !hasPresets || !canCompile || !policy.test}
            title={
              !canCompile
                ? '本场不允许编译'
                : !policy.test
                  ? '本场不提供预设用例'
                  : hasPresets
                    ? '跑本题附带的预设用例，只给差异提示'
                    : '本题没有预设用例'
            }
          >
            ▶ 预设
          </button>
          <button
            type="button"
            className="wb-run"
            onClick={onRunCustom}
            disabled={busy || !canCompile}
            title={!canCompile ? '本场不允许编译' : policy.run ? '用你输入的 stdin 跑一次，只看输出' : '本场只允许编译，不运行'}
          >
            {policy.run ? '▶ 自定义' : '⚙ 仅编译'} <kbd>{policy.run ? 'Ctrl+Alt+N' : ''}</kbd>
          </button>
          <button
            type="button"
            className="wb-run"
            onClick={onDebugStart}
            disabled={busy || !canCompile || !policy.debug}
            title={!policy.debug ? '本场不允许调试' : '打断点、单步看变量（F5）'}
          >
            ▶ 调试 <kbd>F5</kbd>
          </button>
          <button type="button" className="wb-run wb-run-stop" onClick={onStop} disabled={!busy}>
            ■ 停止
          </button>
          {!canCompile && <span className="wb-run-hint">本场不允许编译</span>}
          {busy && <span className="wb-run-hint">{runPhase === 'building' ? '编译中…' : '运行中…'}</span>}
          {!busy && debugMessage ? (
            <span className="wb-run-err" title={debugMessage}>
              {debugMessage}
            </span>
          ) : null}
        </div>
      )}

      {panel}
    </section>
  )
}
