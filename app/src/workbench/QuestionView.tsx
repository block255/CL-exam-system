/** 题面：内容块 + 小问作答 */
import type { Question, SubQuestion } from '@hust-exam/shared'
// 题面块由 packages/exam-ui 提供：试卷编辑器的实时预览用的是同一份，
// 否则会出现"编辑器里排版好好的、学生那边错位"
import { ContentBlockView } from '@hust-exam/exam-ui'
import { isSubAnswered, type ExamState } from '../state/exam'

export interface QuestionViewProps {
  question: Question
  /** 第几题（全局序号） */
  number: number
  state: ExamState
  onChoose: (subId: string, value: number[]) => void
  onFill: (subId: string, index: number, value: string) => void
}

export default function QuestionView({ question, number, state, onChoose, onFill }: QuestionViewProps) {
  return (
    <section className={`wb-question${question.editor === 'on' ? ' has-editor' : ''}`}>
      <div className="wb-question-inner">
        <div className="wb-question-head">
          <span className="wb-question-title">
            第 {number} 题{question.title ? ` · ${question.title}` : ''}
          </span>
          {typeof question.score === 'number' && <span className="wb-question-score">{question.score} 分</span>}
        </div>

        {question.content.map((block, i) => (
          <ContentBlockView key={i} block={block} />
        ))}

        <div className="wb-subs">
          {question.subs.map((sub, i) => (
            <SubView
              key={sub.id}
              sub={sub}
              index={i}
              state={state}
              onChoose={onChoose}
              onFill={onFill}
            />
          ))}
        </div>
      </div>
    </section>
  )
}

function SubView({
  sub,
  index,
  state,
  onChoose,
  onFill,
}: {
  sub: SubQuestion
  index: number
  state: ExamState
  onChoose: (subId: string, value: number[]) => void
  onFill: (subId: string, index: number, value: string) => void
}) {
  const answered = isSubAnswered(state, sub)
  const label = sub.prompt ?? (state.paper.sections.length > 0 ? '' : '')

  if (sub.answer.kind === 'choice') {
    const selected = state.choiceAnswers[sub.id] ?? []
    const multiple = sub.answer.multiple
    return (
      <div className="wb-sub">
        <div className="wb-sub-head">
          <span className="wb-sub-label">({index + 1})</span>
          {label && <span className="wb-sub-prompt">{label}</span>}
          <span className={`wb-sub-state${answered ? ' is-on' : ''}`}>已答</span>
        </div>
        <div className="wb-options">
          {sub.answer.options.map((option, oi) => {
            const checked = selected.includes(oi)
            return (
              <label key={oi} className={`wb-option${checked ? ' is-checked' : ''}`}>
                <input
                  type={multiple ? 'checkbox' : 'radio'}
                  name={sub.id}
                  checked={checked}
                  onChange={() => {
                    if (multiple) {
                      onChoose(
                        sub.id,
                        checked ? selected.filter((n) => n !== oi) : [...selected, oi].sort((a, b) => a - b),
                      )
                    } else {
                      onChoose(sub.id, [oi])
                    }
                  }}
                />
                <span className="wb-option-key">{String.fromCharCode(65 + oi)}</span>
                <span className="wb-option-text">{option}</span>
              </label>
            )
          })}
        </div>
      </div>
    )
  }

  if (sub.answer.kind === 'blank') {
    const blank = sub.answer
    const values = state.blankAnswers[sub.id] ?? []
    return (
      <div className="wb-sub">
        <div className="wb-sub-head">
          <span className="wb-sub-label">({index + 1})</span>
          {label && <span className="wb-sub-prompt">{label}</span>}
          <span className={`wb-sub-state${answered ? ' is-on' : ''}`}>已答</span>
        </div>
        <div className="wb-blanks">
          {Array.from({ length: blank.blanks }, (_, bi) => (
            <input
              key={bi}
              className="wb-blank"
              value={values[bi] ?? ''}
              maxLength={blank.maxLength}
              onChange={(e) => onFill(sub.id, bi, e.target.value)}
              placeholder={blank.blanks > 1 ? `第 ${bi + 1} 空` : '在此填写'}
            />
          ))}
        </div>
      </div>
    )
  }

  // 代码题：作答在右侧编辑器
  return (
    <div className="wb-sub">
      <div className="wb-sub-head">
        <span className="wb-sub-label">({index + 1})</span>
        <span className="wb-sub-prompt">编程题：请在右侧编辑器中作答</span>
        <span className={`wb-sub-state${answered ? ' is-on' : ''}`}>已答</span>
      </div>
      <div className="wb-empty wb-empty-sm">
        语言 {sub.answer.language} · 初始文件 {sub.answer.files.length} 个
      </div>
    </div>
  )
}
