import { useState } from 'react'
import type { ContentBlock } from '@hust-exam/shared'
import {
  addSub,
  allLeavesManual,
  moveSub,
  pickChoice,
  reconcileChoice,
  removeBlank,
  removeSub,
  rescaleChildren,
  setBlankAnswer,
  setBlankCount,
  setBlankScore,
  setQuestionScore,
  setSubScore,
  updateQuestion,
  updateSub,
  type DraftBlankKey,
  type DraftChoiceKey,
  type DraftQuestion,
  type DraftSub,
  type PaperDraft,
  type Scores,
} from '@hust-exam/editor-core'
import { CodeSubEditor } from './CodeSubEditor'
import { ContextMenu, type MenuEntry } from './ContextMenu'
import { useDialogs } from './Dialogs'
import { MonacoEditor } from './MonacoEditor'
import { NumberField } from './NumberField'
import { ScoreButton } from './ScoreButton'
import { openTextMenu, isEditableTarget } from './text-menu'
import { questionNumber } from './question-number'

export interface QuestionEditorProps {
  draft: PaperDraft
  questionId: string
  scores: Scores
  /** 右栏「完整输入输出」正在看第几条用例；表格高亮这一行 */
  selectedCase?: number
  onSelectCase?: (index: number) => void
  onChange: (draft: PaperDraft) => void
  onToast: (message: string) => void
  /** 当前小问的参考解生成进度（只对编程小问有意义） */
  generation?: { subId: string; total: number; done: number } | null
  /** 上一次生成里失败的用例（带小问 id，避免把别的题的失败标到这道题上） */
  genFailureState?: { subId: string; failures: Record<number, string> } | null
  onGenerate: (subId: string, indexes?: number[]) => void
  onCancelGenerate: () => void
}

export type QuestionKind = 'choice' | 'blank' | 'code'

export const KIND_LABEL: Record<QuestionKind, string> = {
  choice: '选择题',
  blank: '填空题',
  code: '编程题',
}

/** 题的主体类型由内容推导：有编程小问 = 编程题；否则看唯一那个作答项。 */
export function kindOf(question: DraftQuestion): QuestionKind {
  if (question.subs.some((sub) => sub.spec.kind === 'code')) return 'code'
  const first = question.subs[0]
  return first?.spec.kind === 'blank' ? 'blank' : 'choice'
}

interface MenuState {
  x: number
  y: number
  subId: string
}

export function QuestionEditor({
  draft,
  questionId,
  scores,
  selectedCase,
  onSelectCase,
  onChange,
  onToast,
  generation = null,
  genFailureState = null,
  onGenerate,
  onCancelGenerate,
}: QuestionEditorProps): React.JSX.Element {
  const dialogs = useDialogs()
  const found = findQuestion(draft, questionId)
  if (found === null) return <div className="pane">题目不存在</div>
  const { question } = found
  const number = questionNumber(draft, question.id)
  const kind = kindOf(question)
  const total = scores.questions[question.id] ?? 0
  const promptSubs = question.subs.filter((sub) => sub.spec.kind !== 'code')
  const codeSub = question.subs.find((sub) => sub.spec.kind === 'code')
  const [menu, setMenu] = useState<MenuState | null>(null)

  const patch = (next: Partial<DraftQuestion>): void => {
    onChange(updateQuestion(draft, question.id, (current) => ({ ...current, ...next })))
  }

  const setTotal = (next: number | undefined): void => {
    void (async () => {
      if (next === undefined) {
        onChange(setQuestionScore(draft, question.id, undefined))
        return
      }
      if (allLeavesManual(draft, question.id)) {
        const ok = await dialogs.confirm({
          title: '子级分数都是手写的',
          message: `按现在的比例，把这一题的手写分重算成 ${next} 分？`,
          confirmText: '按比例重算',
        })
        if (!ok) return
        onChange(rescaleChildren(draft, { kind: 'question', id: question.id }, next))
        return
      }
      onChange(setQuestionScore(draft, question.id, next))
    })()
  }

  const menuEntries = (subId: string): MenuEntry[] => {
    const index = promptSubs.findIndex((sub) => sub.id === subId)
    return [
      { label: '上移', disabled: index <= 0, onSelect: () => onChange(moveSub(draft, subId, -1)) },
      { label: '下移', disabled: index < 0 || index >= promptSubs.length - 1, onSelect: () => onChange(moveSub(draft, subId, 1)) },
      {
        label: '删除',
        danger: true,
        onSelect: () => {
          void (async () => {
            const ok = await dialogs.confirm({
              title: '删除这一问？',
              message: '这一问的选项 / 空 / 分都会一起删掉。',
              confirmText: '删除',
              danger: true,
            })
            if (!ok) return
            onChange(removeSub(draft, subId))
            onToast('已删除')
          })()
        },
      },
    ]
  }

  return (
    <div className="pane">
      <div className="pane-head">
        <h2>
          第 {number} 题 <span className={`tag type-${kind}`}>{KIND_LABEL[kind]}</span>
          {question.title !== undefined && question.title.trim() !== '' ? (
            <span className="muted"> · {question.title}</span>
          ) : null}
        </h2>
        <ScoreButton value={total} manual={question.manualScore} onManual={setTotal} title="题目分" />
      </div>

      <label className="field name-field">
        <span>题目名</span>
        <input value={question.title ?? ''} onChange={(event) => patch({ title: event.target.value })} />
      </label>

      <StemEditor question={question} patch={patch} />

      {kind === 'choice' || kind === 'blank' ? (
        question.subs[0] === undefined ? null : question.subs[0].spec.kind === 'choice' ? (
          <ChoiceBody draft={draft} sub={question.subs[0]} onChange={onChange} />
        ) : (
          <BlankBody draft={draft} sub={question.subs[0]} scores={scores} onChange={onChange} />
        )
      ) : null}

      {kind === 'code' ? (
        <>
          <div className="section-head">
            <h3>小问</h3>
            <div className="pane-actions">
              <button
                type="button"
                onClick={() => {
                  onChange(addSub(draft, question.id, 'choice'))
                  onToast('已添加选择题小问')
                }}
              >
                ＋ 选择题
              </button>
              <button
                type="button"
                onClick={() => {
                  onChange(addSub(draft, question.id, 'blank'))
                  onToast('已添加填空题小问')
                }}
              >
                ＋ 填空题
              </button>
            </div>
          </div>

          {promptSubs.length === 0 ? <div className="empty-hint">还没有小问。需要"前菜"就加一个。</div> : null}

          {promptSubs.map((sub, index) => (
            <PromptSubCard
              key={sub.id}
              draft={draft}
              sub={sub}
              index={index}
              scores={scores}
              onChange={onChange}
              onContextMenu={(event) => {
                if (isEditableTarget(event.target)) return
                event.preventDefault()
                setMenu({ x: event.clientX, y: event.clientY, subId: sub.id })
              }}
            />
          ))}

          {codeSub !== undefined ? (
            <CodeSubEditor
              draft={draft}
              questionId={question.id}
              sub={codeSub}
              scores={scores}
              selectedCase={selectedCase}
              onSelectCase={onSelectCase}
              onChange={onChange}
              onToast={onToast}
              generation={generation !== null && generation.subId === codeSub.id ? generation : null}
              genFailures={genFailureState !== null && genFailureState.subId === codeSub.id ? genFailureState.failures : undefined}
              onGenerate={onGenerate}
              onCancelGenerate={onCancelGenerate}
            />
          ) : null}

          {menu !== null ? <ContextMenu x={menu.x} y={menu.y} entries={menuEntries(menu.subId)} onClose={() => setMenu(null)} /> : null}
        </>
      ) : null}
    </div>
  )
}

// ── 题干：一段文本 + 若干代码块 ──────────────────────────

function StemEditor({ question, patch }: { question: DraftQuestion; patch: (next: Partial<DraftQuestion>) => void }): React.JSX.Element {
  const text = question.content.find((block) => block.kind === 'text')
  const codes = question.content
    .map((block, index) => ({ block, index }))
    .filter((item): item is { block: Extract<ContentBlock, { kind: 'code' }>; index: number } => item.block.kind === 'code')

  const setText = (md: string): void => {
    const rest = question.content.filter((block) => block.kind !== 'text')
    patch({ content: [{ kind: 'text', md }, ...rest] })
  }

  const setCode = (index: number, block: Extract<ContentBlock, { kind: 'code' }>): void => {
    patch({ content: question.content.map((item, i) => (i === index ? block : item)) })
  }

  return (
    <div className="stem">
      <textarea
        className="stem-text"
        rows={4}
        value={text?.kind === 'text' ? text.md : ''}
        onChange={(event) => setText(event.target.value)}
        onContextMenu={(event) => {
          void openTextMenu(event, kindOf(question) === 'blank')
        }}
      />

      {codes.map(({ block, index }) => (
        <div className="content-block" key={index}>
          <div className="content-block-head">
            <select
              className="lang-select"
              value={block.language}
              onChange={(event) => setCode(index, { ...block, language: event.target.value })}
            >
              <option value="c">C</option>
              <option value="cpp">C++</option>
              <option value="python">Python</option>
            </select>
            <button
              className="ghost"
              type="button"
              onClick={() => patch({ content: question.content.filter((_, i) => i !== index) })}
            >
              删除
            </button>
          </div>
          <MonacoEditor
            value={block.source}
            language={block.language}
            minHeight={150}
            digBlank
            onChange={(source) => setCode(index, { ...block, source })}
          />
        </div>
      ))}

      <div className="pane-actions">
        <button
          type="button"
          onClick={() =>
            patch({
              content: [...question.content, { kind: 'code', language: 'c', source: '', readonly: true }],
            })
          }
        >
          ＋ 代码块
        </button>
      </div>
    </div>
  )
}

// ── 选择题 ───────────────────────────────────────────────

function ChoiceBody({ draft, sub, onChange }: { draft: PaperDraft; sub: DraftSub; onChange: (draft: PaperDraft) => void }): React.JSX.Element | null {
  if (sub.spec.kind !== 'choice') return null
  const spec = sub.spec
  const key: DraftChoiceKey = sub.key?.kind === 'choice' ? sub.key : { kind: 'choice', correct: [] }

  const applyOptions = (options: string[], correct: number[]): void => {
    onChange(updateSub(draft, sub.id, (current) => ({ ...current, spec: { ...spec, options }, key: { ...key, correct } })))
  }

  /** 改名 / 追加：下标不动，只挡越界 */
  const setOptions = (options: string[]): void => {
    applyOptions(options, reconcileChoice(key.correct, options.length))
  }

  /** 删除某一项：它后面的正确答案要顺延（否则 "选中 C、删掉 A" 会变成 D） */
  const removeOption = (index: number): void => {
    const options = spec.options.filter((_, i) => i !== index)
    applyOptions(options, reconcileChoice(key.correct, options.length, index))
  }

  const toggleCorrect = (index: number): void => {
    const next = pickChoice(key.correct, index, spec.multiple)
    onChange(updateSub(draft, sub.id, (current) => ({ ...current, key: { ...key, correct: next } })))
  }

  return (
    <div className="sub-body">
      <div className="inline-row">
        <span className="check-inline">
          <input
            type="checkbox"
            aria-label="多选"
            checked={spec.multiple}
            onChange={(event) =>
              onChange(
                updateSub(draft, sub.id, (current) => ({
                  ...current,
                  spec: { ...spec, multiple: event.target.checked },
                  key: { ...key, correct: event.target.checked ? key.correct : key.correct.slice(0, 1) },
                })),
              )
            }
          />
          多选
        </span>
        <label>
          评分规则
          <select
            value={key.scoring ?? 'strict'}
            onChange={(event) =>
              onChange(
                updateSub(draft, sub.id, (current) => ({
                  ...current,
                  key: { ...key, scoring: event.target.value as 'strict' | 'partial' },
                })),
              )
            }
          >
            <option value="strict">全对才给分</option>
            <option value="partial">漏选按比例（错选不得分）</option>
          </select>
        </label>
      </div>

      <div className="options">
        {spec.options.map((option, index) => (
          <div className="option-row" key={index}>
            <span className="check-inline" title="勾选 = 正确答案">
              <input
                type={spec.multiple ? 'checkbox' : 'radio'}
                name={sub.id}
                aria-label={`选项 ${String.fromCharCode(65 + index)} 是正确答案`}
                checked={key.correct.includes(index)}
                onChange={() => toggleCorrect(index)}
              />
              {String.fromCharCode(65 + index)}
            </span>
            <input
              value={option}
              onChange={(event) => setOptions(spec.options.map((item, i) => (i === index ? event.target.value : item)))}
            />
            <button
              className="ghost"
              type="button"
              disabled={spec.options.length <= 2}
              onClick={() => removeOption(index)}
            >
              删
            </button>
          </div>
        ))}
      </div>
      <div className="pane-actions">
        <button type="button" onClick={() => setOptions([...spec.options, ''])}>
          ＋ 选项
        </button>
      </div>
    </div>
  )
}

// ── 填空题：每空一个答案 + 分 ────────────────────────────

function BlankBody({
  draft,
  sub,
  scores,
  onChange,
}: {
  draft: PaperDraft
  sub: DraftSub
  scores: Scores
  onChange: (draft: PaperDraft) => void
}): React.JSX.Element | null {
  if (sub.spec.kind !== 'blank') return null
  const spec = sub.spec
  const key: DraftBlankKey = sub.key?.kind === 'blank' ? sub.key : { kind: 'blank', blanks: [] }
  const normalize = key.normalize ?? ['trim']

  const toggleNormalize = (value: 'trim' | 'ignoreCase' | 'fullWidth'): void => {
    const next = normalize.includes(value) ? normalize.filter((item) => item !== value) : [...normalize, value]
    onChange(updateSub(draft, sub.id, (current) => ({ ...current, key: { ...key, normalize: next } })))
  }

  return (
    <div className="sub-body">
      <div className="inline-row">
        <label>
          空数
          <NumberField
            className="narrow"
            value={spec.blanks}
            min={1}
            max={20}
            onChange={(next) => {
              if (next !== undefined) onChange(setBlankCount(draft, sub.id, next))
            }}
          />
        </label>
        <label>
          评分规则
          <select
            value={key.scoring ?? 'partial'}
            onChange={(event) =>
              onChange(
                updateSub(draft, sub.id, (current) => ({
                  ...current,
                  key: { ...key, scoring: event.target.value as 'strict' | 'partial' },
                })),
              )
            }
          >
            <option value="partial">按空累加</option>
            <option value="strict">全对才给分</option>
          </select>
        </label>
        <span className="check-group">
          归一化：
          {(['trim', 'ignoreCase', 'fullWidth'] as const).map((value) => (
            <span className="check-inline" key={value}>
              <input
                type="checkbox"
                aria-label={value === 'trim' ? '去空白' : value === 'ignoreCase' ? '忽略大小写' : '全角转半角'}
                checked={normalize.includes(value)}
                onChange={() => toggleNormalize(value)}
              />
              {value === 'trim' ? '去空白' : value === 'ignoreCase' ? '忽略大小写' : '全角转半角'}
            </span>
          ))}
        </span>
      </div>

      <div className="blank-rows">
        {Array.from({ length: spec.blanks }, (_, index) => (
          <div className="blank-row" key={index}>
            <span className="blank-index">第 {index + 1} 空</span>
            <input
              className="blank-answer"
              value={key.blanks[index]?.answer ?? ''}
              onChange={(event) => onChange(setBlankAnswer(draft, sub.id, index, event.target.value))}
            />
            <label className="blank-score">
              分
              <NumberField
                className="narrow"
                value={key.blanks[index]?.score}
                min={0}
                allowEmpty
                placeholder={String(scores.blanks[`${sub.id}#b${index}`] ?? 0)}
                onChange={(next) => onChange(setBlankScore(draft, sub.id, index, next))}
              />
            </label>
            <button
              className="ghost"
              type="button"
              disabled={spec.blanks <= 1}
              title={spec.blanks <= 1 ? '至少留一个空' : '删掉这一空，后面的空顺延'}
              onClick={() => onChange(removeBlank(draft, sub.id, index))}
            >
              删
            </button>
          </div>
        ))}
      </div>

      <div className="pane-actions">
        <button
          type="button"
          disabled={spec.blanks >= 20}
          onClick={() => onChange(setBlankCount(draft, sub.id, spec.blanks + 1))}
        >
          ＋ 空
        </button>
      </div>
    </div>
  )
}

// ── 编程题里的小问（前菜） ───────────────────────────────

function PromptSubCard({
  draft,
  sub,
  index,
  scores,
  onChange,
  onContextMenu,
}: {
  draft: PaperDraft
  sub: DraftSub
  index: number
  scores: Scores
  onChange: (draft: PaperDraft) => void
  onContextMenu: (event: React.MouseEvent) => void
}): React.JSX.Element {
  const total = scores.subs[sub.id] ?? 0
  const label = sub.spec.kind === 'choice' ? '选择题' : '填空题'

  return (
    <div className="sub-card" onContextMenu={onContextMenu}>
      <div className="sub-head">
        <div>
          <strong>
            小问 {index + 1} · {label}
          </strong>
        </div>
        <div className="sub-head-actions">
          {sub.spec.kind === 'choice' ? (
            <ScoreButton
              value={total}
              manual={sub.manualScore}
              onManual={(next) => onChange(setSubScore(draft, sub.id, next))}
              title="这一问的分"
            />
          ) : (
            <span className="muted">{total} 分</span>
          )}
        </div>
      </div>

      <textarea
        className="sub-prompt"
        rows={2}
        value={sub.prompt ?? ''}
        onChange={(event) => onChange(updateSub(draft, sub.id, (current) => ({ ...current, prompt: event.target.value })))}
        onContextMenu={(event) => {
          void openTextMenu(event, sub.spec.kind === 'blank')
        }}
      />

      {sub.spec.kind === 'choice' ? <ChoiceBody draft={draft} sub={sub} onChange={onChange} /> : null}
      {sub.spec.kind === 'blank' ? <BlankBody draft={draft} sub={sub} scores={scores} onChange={onChange} /> : null}
    </div>
  )
}

function findQuestion(draft: PaperDraft, id: string): { question: DraftQuestion } | null {
  for (const section of draft.sections) {
    const question = section.questions.find((item) => item.id === id)
    if (question !== undefined) return { question }
  }
  return null
}
