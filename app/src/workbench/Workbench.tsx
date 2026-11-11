/** 工作台：顶栏 / 左栏 / 题面 / 编辑器 / 底部面板 / 状态栏 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { mockPaper, mockStudent } from '../mock/paper'
import { codeSubOf, isQuestionAnswered, questionUsesEditor, useExam } from '../state/exam'
import { useRun, type RunRequest } from '../engine/useRun'
import BottomPanel from './BottomPanel'
import EditorPane, { type EditorApi } from './EditorPane'
import LeftPanel, { type LeftView } from './LeftPanel'
import QuestionView from './QuestionView'
import ShortcutsModal from './ShortcutsModal'
import StatusBar from './StatusBar'
import TopBar from './TopBar'

/** 状态栏高度、顶栏高度：算面板比例时要用 */
const STATUS_H = 24
const TOP_H = 44
const PANEL_MIN = 100
/** 底部面板默认占编辑器列高的比例（用户 2026-11-11 定） */
const DEFAULT_PANEL_RATIO = 0.382

export default function Workbench() {
  const exam = useExam(mockPaper)
  const { state, current } = exam
  // 解构出稳定的回调引用：exam 对象每次渲染都是新的，直接拿它当依赖会让 effect 反复重建
  const { tick, markSaved, choose, fill, editFile, addFile, renameFile, deleteFile } = exam

  const [ratio, setRatio] = useState(0.45)
  const [cursor, setCursor] = useState({ line: 1, column: 1 })
  const [showSaved, setShowSaved] = useState(false)
  const [finishOpen, setFinishOpen] = useState(false)
  const [keysOpen, setKeysOpen] = useState(false)
  const [panelRatio, setPanelRatio] = useState(DEFAULT_PANEL_RATIO)
  const [panelCollapsed, setPanelCollapsed] = useState(false)
  const [viewportHeight, setViewportHeight] = useState(() => window.innerHeight)
  const [leftView, setLeftView] = useState<LeftView>('questions')
  const [preview, setPreview] = useState<{ path: string; content: string } | null>(null)
  const saveTimer = useRef<number | null>(null)
  const mainRef = useRef<HTMLElement | null>(null)
  const draggingRef = useRef(false)
  const draggingPanelRef = useRef(false)
  const editorApiRef = useRef<EditorApi | null>(null)

  const run = useRun()

  // 面板高度按**比例**算，窗口缩放也跟着走（写死像素时缩窗口会挤爆编辑器）
  useEffect(() => {
    const onResize = () => setViewportHeight(window.innerHeight)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const columnHeight = Math.max(240, viewportHeight - TOP_H - STATUS_H)
  const panelHeight = Math.max(PANEL_MIN, Math.round(columnHeight * panelRatio))

  const question = current?.question ?? null
  const hasEditor = question !== null && questionUsesEditor(question)
  const codeFound = question ? codeSubOf(question) : null
  const presets = codeFound?.answer.presets ?? []

  // 计时（mock：本地倒计时；正式版以服务端时间为准）
  useEffect(() => {
    const id = window.setInterval(() => tick(), 1000)
    return () => window.clearInterval(id)
  }, [tick])

  // 切题：停掉上一个运行，清空面板内容与波浪线
  useEffect(() => {
    run.stop()
    run.reset()
    editorApiRef.current?.setMarkers([])
    // run.stop / run.reset 都是稳定引用，这里只跟题号走
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.currentQuestionId])

  // 编译诊断 → 编辑器波浪线
  useEffect(() => {
    editorApiRef.current?.setMarkers(run.diagnostics)
  }, [run.diagnostics])

  // 自动保存的"闪一下"
  const pingSaved = useCallback(() => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      markSaved()
      setShowSaved(true)
      window.setTimeout(() => setShowSaved(false), 1200)
    }, 700)
  }, [markSaved])

  // 手动保存：立即落盘（自动保存仍然生效，这只是给学生一个确定感）
  const saveNow = useCallback(() => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    markSaved()
    setShowSaved(true)
    window.setTimeout(() => setShowSaved(false), 1200)
  }, [markSaved])

  const onChoose = useCallback(
    (subId: string, value: number[]) => {
      choose(subId, value)
      pingSaved()
    },
    [choose, pingSaved],
  )
  const onFill = useCallback(
    (subId: string, index: number, value: string) => {
      fill(subId, index, value)
      pingSaved()
    },
    [fill, pingSaved],
  )
  const onEditFile = useCallback(
    (subId: string, path: string, content: string) => {
      editFile(subId, path, content)
      pingSaved()
    },
    [editFile, pingSaved],
  )

  const flatQuestions = useMemo(() => state.paper.sections.flatMap((s) => s.questions), [state.paper])
  const questionNumber = useMemo(
    () => Math.max(1, flatQuestions.findIndex((q) => q.id === state.currentQuestionId) + 1),
    [flatQuestions, state.currentQuestionId],
  )

  // ── 文件管理 ──────────────────────────────────────────

  /** 题目下发的文件名：这些不能改名/删除 */
  const originalPaths = useMemo(
    () => new Set((codeFound?.answer.files ?? []).map((file) => file.path)),
    [codeFound],
  )

  const onCreateFile = useCallback(() => {
    if (!codeFound) return
    const files = state.codeFiles[codeFound.sub.id] ?? {}
    const entry = codeFound.answer.entryFile
    const dot = entry === undefined ? -1 : entry.lastIndexOf('.')
    const ext = dot > 0 ? (entry as string).slice(dot) : '.c'
    let name = `untitled${ext}`
    let index = 2
    while (files[name] !== undefined) {
      name = `untitled${index}${ext}`
      index += 1
    }
    addFile(codeFound.sub.id, name)
    setLeftView('files')
    pingSaved()
  }, [codeFound, state.codeFiles, addFile, pingSaved])

  const onRenameFile = useCallback(
    (path: string, next: string) => {
      if (!codeFound) return
      renameFile(codeFound.sub.id, path, next)
      pingSaved()
    },
    [codeFound, renameFile, pingSaved],
  )

  const onDeleteFile = useCallback(
    (path: string) => {
      if (!codeFound) return
      deleteFile(codeFound.sub.id, path)
      pingSaved()
    },
    [codeFound, deleteFile, pingSaved],
  )

  const onPreviewOriginal = useCallback(
    (path: string) => {
      const file = codeFound?.answer.files.find((item) => item.path === path)
      if (file) setPreview({ path: file.path, content: file.content })
    },
    [codeFound],
  )

  // 恢复此文件 / 重置本题
  const onRestoreFile = useCallback(() => {    if (!codeFound) return
    const path = state.activeFile[codeFound.sub.id]
    if (!path) return
    const original = codeFound.answer.files.find((f) => f.path === path)
    editFile(codeFound.sub.id, path, original?.content ?? '')
    pingSaved()
  }, [codeFound, state.activeFile, editFile, pingSaved])

  const onResetQuestion = useCallback(() => {
    if (!codeFound) return
    for (const f of codeFound.answer.files) {
      editFile(codeFound.sub.id, f.path, f.content)
    }
    pingSaved()
  }, [codeFound, editFile, pingSaved])

  // ── 运行测试 ──────────────────────────────────────────

  const buildRequest = useCallback((): RunRequest | null => {
    if (!question || !codeFound) return null
    const files = state.codeFiles[codeFound.sub.id] ?? {}
    return {
      examId: state.paper.examId,
      questionId: question.id,
      language: codeFound.answer.language,
      entryFile: codeFound.answer.entryFile,
      files: Object.entries(files).map(([path, content]) => ({ path, content })),
      compileArgs: codeFound.answer.compileArgs,
      timeLimitMs: codeFound.answer.timeLimitMs,
    }
  }, [question, codeFound, state.codeFiles, state.paper.examId])

  const runCustom = useCallback(() => {
    const request = buildRequest()
    if (request === null) return
    setPanelCollapsed(false)
    void run.startCustom(request)
  }, [buildRequest, run])

  const runPreset = useCallback(() => {
    const request = buildRequest()
    if (request === null || presets.length === 0) return
    setPanelCollapsed(false)
    void run.startPresets(request, presets)
  }, [buildRequest, presets, run])

  // 快捷键：只在这里注册"编辑器之外"的键；编辑器内的交给 Monaco
  const handlersRef = useRef({ runCustom, setKeysOpen, keysOpen, setPanelCollapsed })
  handlersRef.current = { runCustom, setKeysOpen, keysOpen, setPanelCollapsed }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const current = handlersRef.current

      if (event.key === 'F1') {
        event.preventDefault()
        current.setKeysOpen(!current.keysOpen)
        return
      }
      if (event.key === 'Escape' && current.keysOpen) {
        current.setKeysOpen(false)
        return
      }
      if (event.code === 'Backquote' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        current.setPanelCollapsed((prev) => !prev)
        return
      }
      if (event.ctrlKey && event.altKey && event.code === 'KeyN') {
        event.preventDefault()
        current.runCustom()
      }
    }

    // 捕获阶段：抢在 Monaco 与浏览器默认行为之前
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  // ── 拖拽 ──────────────────────────────────────────────

  const onDividerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = true
    e.currentTarget.setPointerCapture(e.pointerId)
  }, [])
  const onDividerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return
    const main = mainRef.current
    if (!main) return
    const rect = main.getBoundingClientRect()
    const next = (e.clientX - rect.left) / rect.width
    setRatio(Math.min(0.75, Math.max(0.25, next)))
  }, [])
  const onDividerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = false
    e.currentTarget.releasePointerCapture(e.pointerId)
  }, [])

  const onPanelResizeStart = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    draggingPanelRef.current = true
    e.currentTarget.setPointerCapture(e.pointerId)
  }, [])
  const onPanelResizeMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!draggingPanelRef.current) return
      const next = window.innerHeight - STATUS_H - e.clientY
      setPanelRatio(Math.min(0.7, Math.max(0.15, next / columnHeight)))
    },
    [columnHeight],
  )
  const onPanelResizeEnd = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    draggingPanelRef.current = false
    e.currentTarget.releasePointerCapture(e.pointerId)
  }, [])

  // ── 交卷 ──────────────────────────────────────────────

  const unanswered = flatQuestions.filter((q) => !isQuestionAnswered(state, q)).length
  const markedCount = Object.values(state.marks).filter(Boolean).length

  return (
    <div className="wb">
      <TopBar
        title={state.paper.title}
        studentId={mockStudent.studentId}
        studentName={mockStudent.name}
        remainingSec={state.remainingSec}
        showSaved={showSaved}
        onSave={saveNow}
        onShortcuts={() => setKeysOpen(true)}
        onFinish={() => setFinishOpen(true)}
      />

      <div className="wb-body">
        {question && (
          <LeftPanel
            paper={state.paper}
            state={state}
            currentQuestion={question}
            view={leftView}
            onViewChange={setLeftView}
            onGoto={exam.goto}
            onToggleMark={exam.toggleMark}
            onActivateFile={(subId, path) => exam.setActiveFile(subId, path)}
            onCreateFile={onCreateFile}
            onPreviewOriginal={onPreviewOriginal}
          />
        )}

        <main
          ref={mainRef}
          className={`wb-main${hasEditor ? '' : ' no-editor'}`}
          style={hasEditor ? { gridTemplateColumns: `${ratio * 100}fr 6px ${(1 - ratio) * 100}fr` } : undefined}
        >
          {question ? (
            <QuestionView
              question={question}
              number={questionNumber}
              state={state}
              onChoose={onChoose}
              onFill={onFill}
            />
          ) : (
            <div className="wb-empty">没有题目</div>
          )}

          {hasEditor && question && codeFound && (
            <>
              <div
                className="wb-divider"
                role="separator"
                aria-orientation="vertical"
                onPointerDown={onDividerDown}
                onPointerMove={onDividerMove}
                onPointerUp={onDividerUp}
              />
              <EditorPane
                sub={codeFound.sub}
                answer={codeFound.answer}
                files={state.codeFiles[codeFound.sub.id] ?? {}}
                activePath={state.activeFile[codeFound.sub.id]}
                runPhase={run.phase}
                hasPresets={presets.length > 0}
                apiRef={editorApiRef}
                originalPaths={originalPaths}
                onChange={(path, content) => onEditFile(codeFound.sub.id, path, content)}
                onActivateFile={(path) => exam.setActiveFile(codeFound.sub.id, path)}
                onCreateFile={onCreateFile}
                onRenameFile={onRenameFile}
                onDeleteFile={onDeleteFile}
                onOpenFileList={() => setLeftView('files')}
                onCursor={(line, column) => setCursor({ line, column })}
                onRestoreFile={onRestoreFile}
                onResetQuestion={onResetQuestion}
                onSave={saveNow}
                onRunPreset={runPreset}
                onRunCustom={runCustom}
                onStop={run.stop}
                panel={
                  <BottomPanel
                    tab={run.tab}
                    onTab={run.setTab}
                    phase={run.phase}
                    lines={run.lines}
                    cases={run.cases}
                    diagnostics={run.diagnostics}
                    exitInfo={run.exitInfo}
                    height={panelHeight}
                    collapsed={panelCollapsed}
                    onToggleCollapse={() => setPanelCollapsed((prev) => !prev)}
                    onResizeStart={onPanelResizeStart}
                    onResizeMove={onPanelResizeMove}
                    onResizeEnd={onPanelResizeEnd}
                    onStdin={run.sendStdin}
                    onEof={run.sendEof}
                    onStop={run.stop}
                    onClear={run.clearTerminal}
                    onJump={(diagnostic) => editorApiRef.current?.goto(diagnostic.file, diagnostic.line, diagnostic.column)}
                  />
                }
              />
            </>
          )}
        </main>
      </div>

      <StatusBar
        language={codeFound?.answer.language ?? '—'}
        line={cursor.line}
        column={cursor.column}
        showSaved={showSaved}
        hasEditor={hasEditor}
      />

      {keysOpen && <ShortcutsModal onClose={() => setKeysOpen(false)} />}

      {preview !== null && (
        <div className="wb-modal-mask" onClick={() => setPreview(null)}>
          <div className="wb-modal wb-preview" onClick={(e) => e.stopPropagation()}>
            <div className="wb-modal-title">
              题目原始版本 · {preview.path}
              <span className="wb-preview-lock">只读</span>
            </div>
            <pre className="wb-preview-code">{preview.content}</pre>
            <div className="wb-modal-actions">
              <button
                type="button"
                className="wb-ghost"
                onClick={() => {
                  void navigator.clipboard.writeText(preview.content)
                }}
              >
                复制全文
              </button>
              <button type="button" className="wb-primary" onClick={() => setPreview(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {finishOpen && (
        <div className="wb-modal-mask" onClick={() => setFinishOpen(false)}>
          <div className="wb-modal" onClick={(e) => e.stopPropagation()}>
            <div className="wb-modal-title">确认交卷</div>
            <ul className="wb-modal-list">
              <li>未作答 {unanswered} 题</li>
              <li>标记待复查 {markedCount} 题</li>
            </ul>
            <p className="wb-modal-note">交卷与上传尚未接入，这里只做流程占位。</p>
            <div className="wb-modal-actions">
              <button type="button" className="wb-ghost" onClick={() => setFinishOpen(false)}>
                返回检查
              </button>
              <button type="button" className="wb-primary" disabled title="待接入服务端">
                确认交卷
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
