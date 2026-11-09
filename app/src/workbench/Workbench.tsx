/** 工作台：顶栏 / 左栏 / 题面 / 编辑器 / 状态栏 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { mockPaper, mockStudent } from '../mock/paper'
import { codeSubOf, isQuestionAnswered, questionUsesEditor, useExam } from '../state/exam'
import EditorPane from './EditorPane'
import LeftPanel from './LeftPanel'
import QuestionView from './QuestionView'
import StatusBar from './StatusBar'
import TopBar from './TopBar'

export default function Workbench() {
  const exam = useExam(mockPaper)
  const { state, current } = exam
  // 解构出稳定的回调引用：exam 对象每次渲染都是新的，直接拿它当依赖会让 effect 反复重建
  const { tick, markSaved, choose, fill, editFile } = exam

  const [ratio, setRatio] = useState(0.45)
  const [cursor, setCursor] = useState({ line: 1, column: 1 })
  const [showSaved, setShowSaved] = useState(false)
  const [finishOpen, setFinishOpen] = useState(false)
  const saveTimer = useRef<number | null>(null)
  const mainRef = useRef<HTMLElement | null>(null)
  const draggingRef = useRef(false)

  const question = current?.question ?? null
  const hasEditor = question !== null && questionUsesEditor(question)
  const codeFound = question ? codeSubOf(question) : null

  // 计时（mock：本地倒计时；正式版以服务端时间为准）
  useEffect(() => {
    const id = window.setInterval(() => tick(), 1000)
    return () => window.clearInterval(id)
  }, [tick])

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

  // 恢复此文件 / 重置本题
  const onRestoreFile = useCallback(() => {
    if (!codeFound) return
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

  // 分隔条拖拽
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
        onFinish={() => setFinishOpen(true)}
      />

      <div className="wb-body">
        {question && (
          <LeftPanel
            paper={state.paper}
            state={state}
            currentQuestion={question}
            onGoto={exam.goto}
            onToggleMark={exam.toggleMark}
            onActivateFile={(subId, path) => exam.setActiveFile(subId, path)}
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
                onChange={(path, content) => onEditFile(codeFound.sub.id, path, content)}
                onActivateFile={(path) => exam.setActiveFile(codeFound.sub.id, path)}
                onCursor={(line, column) => setCursor({ line, column })}
                onRestoreFile={onRestoreFile}
                onResetQuestion={onResetQuestion}
                onSave={saveNow}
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
