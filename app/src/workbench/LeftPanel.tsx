/** 左栏：题目导航 / 我的文件 双视图（文件视图只在编程题出现） */
import { useState } from 'react'
import type { Paper, Question } from '@hust-exam/shared'
import {
  codeSubOf,
  isQuestionAnswered,
  progressOf,
  questionUsesEditor,
  type ExamState,
} from '../state/exam'

export interface LeftPanelProps {
  paper: Paper
  state: ExamState
  currentQuestion: Question
  onGoto: (questionId: string) => void
  onToggleMark: (questionId: string) => void
  onActivateFile: (subId: string, path: string) => void
}

type View = 'questions' | 'files'

export default function LeftPanel({
  paper,
  state,
  currentQuestion,
  onGoto,
  onToggleMark,
  onActivateFile,
}: LeftPanelProps) {
  const [view, setView] = useState<View>('questions')
  const canShowFiles = questionUsesEditor(currentQuestion)
  const effectiveView: View = canShowFiles ? view : 'questions'
  const progress = progressOf(state)

  return (
    <aside className="wb-left">
      <div className="wb-left-tabs">
        <button
          type="button"
          className={`wb-left-tab${effectiveView === 'questions' ? ' is-active' : ''}`}
          onClick={() => setView('questions')}
        >
          题目
        </button>
        {canShowFiles && (
          <button
            type="button"
            className={`wb-left-tab${effectiveView === 'files' ? ' is-active' : ''}`}
            onClick={() => setView('files')}
          >
            文件
          </button>
        )}
      </div>

      {effectiveView === 'questions' ? (
        <QuestionList
          paper={paper}
          state={state}
          onGoto={onGoto}
          onToggleMark={onToggleMark}
          progress={progress}
        />
      ) : (
        <FileList
          question={currentQuestion}
          state={state}
          onActivateFile={onActivateFile}
        />
      )}
    </aside>
  )
}

function QuestionList({
  paper,
  state,
  onGoto,
  onToggleMark,
  progress,
}: {
  paper: Paper
  state: ExamState
  onGoto: (questionId: string) => void
  onToggleMark: (questionId: string) => void
  progress: { answered: number; total: number }
}) {
  let index = 0
  return (
    <>
      <div className="wb-left-body">
        {paper.sections.map((section) => (
          <div key={section.id} className="wb-section">
            <div className="wb-section-title">{section.title}</div>
            {section.questions.map((question) => {
              index += 1
              const no = index
              const answered = isQuestionAnswered(state, question)
              const marked = state.marks[question.id] === true
              const current = state.currentQuestionId === question.id
              return (
                <div
                  key={question.id}
                  className={`wb-q${current ? ' is-current' : ''}${answered ? ' is-answered' : ''}`}
                >
                  <button
                    type="button"
                    className="wb-q-main"
                    onClick={() => onGoto(question.id)}
                    title={`第 ${no} 题`}
                  >
                    <span className="wb-q-no">{no}</span>
                    <span className={`wb-q-dot${answered ? ' is-answered' : ''}`} />
                  </button>
                  <button
                    type="button"
                    className={`wb-q-flag${marked ? ' is-marked' : ''}`}
                    title={marked ? '取消标记' : '标记待复查'}
                    onClick={() => onToggleMark(question.id)}
                  >
                    ⚑
                  </button>
                </div>
              )
            })}
          </div>
        ))}
      </div>
      <div className="wb-left-foot">
        已答 {progress.answered}/{progress.total}
      </div>
    </>
  )
}

function FileList({
  question,
  state,
  onActivateFile,
}: {
  question: Question
  state: ExamState
  onActivateFile: (subId: string, path: string) => void
}) {
  const found = codeSubOf(question)
  if (!found) return <div className="wb-left-body wb-empty">本题不需要写代码</div>

  const { sub, answer } = found
  const files = state.codeFiles[sub.id] ?? {}
  const active = state.activeFile[sub.id]
  const paths = Object.keys(files)
  const touched = state.codeTouched[sub.id] === true

  return (
    <div className="wb-left-body">
      <div className="wb-section">
        <div className="wb-section-title">
          我的文件
          {touched && <span className="wb-touch-dot" title="已修改" />}
        </div>
        {paths.map((path) => (
          <button
            key={path}
            type="button"
            className={`wb-file${path === active ? ' is-active' : ''}`}
            onClick={() => onActivateFile(sub.id, path)}
          >
            {path}
          </button>
        ))}
        <button type="button" className="wb-file wb-file-new" disabled title="待实现">
          ＋ 新建文件
        </button>
      </div>

      <div className="wb-section">
        <div className="wb-section-title">预设测试（只读）</div>
        {answer.presets && answer.presets.length > 0 ? (
          answer.presets.map((preset) => (
            <div key={preset.name} className="wb-asset" title={`输入：${preset.stdin}`}>
              {preset.name}
            </div>
          ))
        ) : (
          <div className="wb-empty wb-empty-sm">题目未提供预设测试</div>
        )}
      </div>
      <div className="wb-section">
        <div className="wb-section-title">题目附带（只读）</div>
        <div className="wb-empty wb-empty-sm">本题未附带文件</div>
      </div>
    </div>
  )
}
