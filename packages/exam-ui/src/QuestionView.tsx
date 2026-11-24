/**
 * 题面 + 小问作答 —— 客户端与试卷编辑器共用。
 *
 * 这里**不认识 ExamState**：只认一个窄的答案视图 + 回调。
 *  - 客户端传自己的作答状态与回调，学生可以点；
 *  - 编辑器传空答案 + `readOnly`，看到的就是"学生刚打开这道题"的样子。
 *
 * 之所以要这样切：编辑器要"实时预览学生视角"，如果组件绑死在客户端的考试状态上，
 * 编辑器就只能复制一份渲染逻辑，两份迟早对不上。
 */
import type { Question, SubQuestion } from '@hust-exam/shared'
import { ContentBlockView } from './ContentBlock.tsx'
import { PresetList } from './PresetList.tsx'
import { isAnswered, type AnswerView } from './answers.ts'
import './question.css'


export interface QuestionViewProps {
  question: Question
  /** 全局题号，用于"第 N 题" */
  number: number
  answers?: AnswerView
  /** 禁用作答控件（编辑器预览 / 考试锁定）；"已答"仍按 `answers` 显示 */
  readOnly?: boolean
  onChoose?: (subId: string, value: number[]) => void
  onFill?: (subId: string, index: number, value: string) => void
}

export function QuestionView({ question, number, answers, readOnly, onChoose, onFill }: QuestionViewProps) {
  // 抽屉（`submit: false`）是草稿，不是作答项：题面里一个字都不该出现
  const subs = question.subs.filter((sub) => sub.submit !== false)
  // 只有一问时不写「(1)」——编号是给多问的题用的
  const numbered = subs.length > 1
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
          {subs.map((sub, i) => (
            <SubView
              key={sub.id}
              sub={sub}
              index={i}
              numbered={numbered}
              answers={answers}
              readOnly={readOnly}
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
  numbered,
  answers,
  readOnly,
  onChoose,
  onFill,
}: {
  sub: SubQuestion
  index: number
  numbered: boolean
  answers?: AnswerView
  readOnly?: boolean
  onChoose?: (subId: string, value: number[]) => void
  onFill?: (subId: string, index: number, value: string) => void
}) {
  const answered = isAnswered(sub, answers)
  const label = sub.prompt ?? ''
  const tag = numbered ? <span className="wb-sub-label">({index + 1})</span> : null

  // 题型与判分规则（只显示；判分以答案为准）。单选在语义上就是"全对才给分"。
  const kindTag =
    sub.answer.kind === 'choice'
      ? sub.answer.multiple
        ? '多选题'
        : '单选题'
      : sub.answer.kind === 'blank'
        ? '填空题'
        : null
  const scoring = sub.answer.scoring ?? (sub.answer.kind === 'choice' ? 'strict' : 'partial')
  const scoringTag =
    sub.answer.kind === 'choice'
      ? !sub.answer.multiple || scoring === 'strict'
        ? '全对才给分'
        : '漏选按比例（错选不得分）'
      : sub.answer.kind === 'blank'
        ? scoring === 'strict'
          ? '全对才给分'
          : '按空累加'
        : scoring === 'strict'
          ? '全过才给分'
          : '按用例分值'
  const meta = (
    <>
      {kindTag !== null ? <span className="wb-meta-tag">{kindTag}</span> : null}
      <span className="wb-meta-tag">{scoringTag}</span>
    </>
  )

  if (sub.answer.kind === 'choice') {
    const selected = answers?.choices?.[sub.id] ?? []
    const multiple = sub.answer.multiple
    return (
      <div className="wb-sub">
        <div className="wb-sub-head">
          {tag}
          {label && <span className="wb-sub-prompt">{label}</span>}
          {meta}
          {numbered ? <span className="wb-sub-score">{sub.score} 分</span> : null}
          <span className={`wb-sub-state${answered ? ' is-on' : ''}`}>已答</span>
        </div>
        <div className="wb-options">
          {sub.answer.options.map((option, oi) => {
            const checked = selected.includes(oi)
            return (
              <label key={oi} className={`wb-option${checked ? ' is-checked' : ''}${readOnly ? ' is-readonly' : ''}`}>
                <input
                  type={multiple ? 'checkbox' : 'radio'}
                  name={sub.id}
                  checked={checked}
                  disabled={readOnly}
                  onChange={() => {
                    if (readOnly) return
                    if (multiple) {
                      onChoose?.(
                        sub.id,
                        checked ? selected.filter((n) => n !== oi) : [...selected, oi].sort((a, b) => a - b),
                      )
                    } else {
                      onChoose?.(sub.id, [oi])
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
    const values = answers?.blanks?.[sub.id] ?? []
    return (
      <div className="wb-sub">
        <div className="wb-sub-head">
          {tag}
          {label && <span className="wb-sub-prompt">{label}</span>}
          {meta}
          {numbered ? <span className="wb-sub-score">{sub.score} 分</span> : null}
          <span className={`wb-sub-state${answered ? ' is-on' : ''}`}>已答</span>
        </div>
        <div className="wb-blanks">
          {Array.from({ length: blank.blanks }, (_, bi) => {
            const score = blank.blankScores?.[bi]
            return (
              <span className="wb-blank-item" key={bi}>
                <input
                  className="wb-blank"
                  value={values[bi] ?? ''}
                  maxLength={blank.maxLength}
                  disabled={readOnly}
                  onChange={(e) => onFill?.(sub.id, bi, e.target.value)}
                  placeholder={blank.blanks > 1 ? `第 ${bi + 1} 空` : '在此填写'}
                />
                {typeof score === 'number' ? <span className="wb-blank-score">{score} 分</span> : null}
              </span>
            )
          })}
        </div>
      </div>
    )
  }

  // 代码题：作答在右侧编辑器
  const presets = sub.answer.presets ?? []
  return (
    <div className="wb-sub">
      <div className="wb-sub-head">
        <span className="wb-sub-label">({index + 1})</span>
        <span className="wb-sub-prompt">编程题：请在右侧编辑器中作答</span>
        {meta}
        {numbered ? <span className="wb-sub-score">{sub.score} 分</span> : null}
        <span className={`wb-sub-state${answered ? ' is-on' : ''}`}>已答</span>
      </div>
      <div className="wb-sub-note">
        语言 {sub.answer.language} · 初始文件 {sub.answer.files.length} 个
      </div>
      {presets.length > 0 ? <PresetList presets={presets} /> : null}
    </div>
  )
}
