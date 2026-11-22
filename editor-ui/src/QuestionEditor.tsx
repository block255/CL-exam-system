import type { ContentBlock } from '@hust-exam/shared'
import {
  addSub,
  removeSub,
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
import { MonacoEditor } from './MonacoEditor'
import { questionNumber } from './question-number'

export interface QuestionEditorProps {
  draft: PaperDraft
  questionId: string
  scores: Scores
  onChange: (draft: PaperDraft) => void
  onToast: (message: string) => void
  /** 当前小问的参考解生成进度（只对编程小问有意义） */
  generation?: { subId: string; total: number; done: number } | null
  /** 上一次生成里失败的用例（带小问 id，避免把别的题的失败标到这道题上） */
  genFailureState?: { subId: string; failures: Record<number, string> } | null
  onGenerate: (subId: string, indexes?: number[]) => void
  onCancelGenerate: () => void
}

export function QuestionEditor({
  draft,
  questionId,
  scores,
  onChange,
  onToast,
  generation = null,
  genFailureState = null,
  onGenerate,
  onCancelGenerate,
}: QuestionEditorProps): React.JSX.Element {
  const found = findQuestion(draft, questionId)
  if (found === null) return <div className="pane">题目不存在</div>
  const { question } = found
  const number = questionNumber(draft, question.id)
  const computed = scores.questions[question.id] ?? 0
  const codeSubs = question.subs.filter((sub) => sub.spec.kind === 'code')

  const patch = (next: Partial<DraftQuestion>): void => {
    onChange(updateQuestion(draft, question.id, (current) => ({ ...current, ...next })))
  }

  const patchContent = (index: number, next: ContentBlock): void => {
    patch({ content: question.content.map((block, i) => (i === index ? next : block)) })
  }

  return (
    <div className="pane">
      <div className="pane-head">
        <h2>
          第 {number} 题 <span className="muted">{question.title?.trim() ? question.title : '未命名'}</span>
        </h2>
        <div className="score-inline">
          <span>{computed} 分</span>
          <input
            type="number"
            min={0}
            value={question.manualScore ?? ''}
            placeholder="自动"
            title="留空 = 自动；填数字 = 手动"
            onChange={(event) => {
              const raw = event.target.value
              onChange(setQuestionScore(draft, question.id, raw === '' ? undefined : Math.max(0, Math.round(Number(raw)))))
            }}
          />
          <small className="hint">题目分；留空按阶段剩余自动分配</small>
        </div>
      </div>

      <div className="form-grid">
        <label className="field">
          <span>题目名</span>
          <input
            value={question.title ?? ''}
            placeholder="可空；左栏显示「未命名」"
            onChange={(event) => patch({ title: event.target.value })}
          />
        </label>
      </div>

      <div className="section-head">
        <h3>题面</h3>
        <div className="pane-actions">
          <button type="button" onClick={() => patch({ content: [...question.content, { kind: 'text', md: '' }] })}>
            ＋ 文本
          </button>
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

      <div className="content-blocks">
        {question.content.length === 0 ? <div className="empty-hint">还没有题面块。加一段文本或一个代码块。</div> : null}
        {question.content.map((block, index) => (
          <div className="content-block" key={index}>
            <div className="content-block-head">
              <span className="tag">{block.kind === 'text' ? '文本' : block.kind === 'code' ? '代码块' : '图片'}</span>
              <button className="ghost" type="button" onClick={() => patch({ content: question.content.filter((_, i) => i !== index) })}>
                删除
              </button>
            </div>
            {block.kind === 'text' ? (
              <textarea
                rows={3}
                value={block.md}
                placeholder="题面文字；只支持 `行内代码` 与 **粗体**"
                onChange={(event) => patchContent(index, { ...block, md: event.target.value })}
              />
            ) : block.kind === 'code' ? (
              <div className="code-block">
                <div className="inline-row">
                  <label>
                    语言
                    <input value={block.language} onChange={(event) => patchContent(index, { ...block, language: event.target.value })} />
                  </label>
                  <label className="check-inline">
                    <input
                      type="checkbox"
                      checked={block.readonly !== false}
                      onChange={(event) => patchContent(index, { ...block, readonly: event.target.checked })}
                    />
                    只读展示
                  </label>
                </div>
                <MonacoEditor
                  value={block.source}
                  language={block.language}
                  minHeight={170}
                  onChange={(source) => patchContent(index, { ...block, source })}
                />
              </div>
            ) : (
              <div className="empty-hint">图片附件一期不做。</div>
            )}
          </div>
        ))}
      </div>

      <div className="section-head">
        <h3>小问</h3>
        <div className="pane-actions">
          <button type="button" onClick={() => { onChange(addSub(draft, question.id, 'choice')); onToast('已加选择题小问') }}>
            ＋ 选择题
          </button>
          <button type="button" onClick={() => { onChange(addSub(draft, question.id, 'blank')); onToast('已加填空题小问') }}>
            ＋ 填空题
          </button>
          <button
            type="button"
            disabled={codeSubs.length > 0}
            title={codeSubs.length > 0 ? '一道题最多一个编程小问' : ''}
            onClick={() => { onChange(addSub(draft, question.id, 'code')); onToast('已加编程小问') }}
          >
            ＋ 编程题
          </button>
        </div>
      </div>

      {question.subs.length === 0 ? <div className="empty-hint">还没有小问。加一个选择 / 填空 / 编程题。</div> : null}

      <div className="subs">
        {question.subs.map((sub, index) => (
          <SubEditor
            key={sub.id}
            draft={draft}
            question={question}
            sub={sub}
            index={index}
            scores={scores}
            onChange={onChange}
            onToast={onToast}
            generation={generation !== null && generation.subId === sub.id ? generation : null}
            genFailures={genFailureState !== null && genFailureState.subId === sub.id ? genFailureState.failures : undefined}
            onGenerate={onGenerate}
            onCancelGenerate={onCancelGenerate}
          />
        ))}
      </div>
    </div>
  )
}

function SubEditor({
  draft,
  question,
  sub,
  index,
  scores,
  onChange,
  onToast,
  generation,
  genFailures,
  onGenerate,
  onCancelGenerate,
}: {
  draft: PaperDraft
  question: DraftQuestion
  sub: DraftSub
  index: number
  scores: Scores
  onChange: (draft: PaperDraft) => void
  onToast: (message: string) => void
  generation: { subId: string; total: number; done: number } | null
  genFailures?: Record<number, string>
  onGenerate: (subId: string, indexes?: number[]) => void
  onCancelGenerate: () => void
}): React.JSX.Element {
  const computed = scores.subs[sub.id] ?? 0
  const kindLabel = sub.spec.kind === 'choice' ? '选择题' : sub.spec.kind === 'blank' ? '填空题' : '编程题'

  return (
    <div className="sub-card">
      <div className="sub-head">
        <div>
          <strong>
            小问 {index + 1} · {kindLabel}
          </strong>
          <span className="muted"> · {computed} 分</span>
        </div>
        <div className="sub-head-actions">
          {sub.spec.kind !== 'code' ? (
            <input
              className="score-mini"
              type="number"
              min={0}
              value={sub.manualScore ?? ''}
              placeholder="自动"
              title="留空 = 自动；填数字 = 手动"
              onChange={(event) => {
                const raw = event.target.value
                onChange(setSubScore(draft, sub.id, raw === '' ? undefined : Math.max(0, Math.round(Number(raw)))))
              }}
            />
          ) : (
            <span className="muted">分 = 用例之和</span>
          )}
          <button
            className="ghost"
            type="button"
            onClick={() => {
              if (!window.confirm(`删除小问 ${index + 1}？`)) return
              onChange(removeSub(draft, sub.id))
              onToast('已删除小问')
            }}
          >
            删除
          </button>
        </div>
      </div>

      <label className="field">
        <span>小问提示（可空）</span>
        <input
          value={sub.prompt ?? ''}
          placeholder="例如：输出是？"
          onChange={(event) => onChange(updateSub(draft, sub.id, (current) => ({ ...current, prompt: event.target.value })))}
        />
      </label>

      {sub.spec.kind === 'choice' ? <ChoiceEditor draft={draft} sub={sub} onChange={onChange} /> : null}
      {sub.spec.kind === 'blank' ? <BlankEditor draft={draft} sub={sub} onChange={onChange} /> : null}
      {sub.spec.kind === 'code' ? (
        <CodeSubEditor
          draft={draft}
          questionId={question.id}
          sub={sub}
          scores={scores}
          onChange={onChange}
          onToast={onToast}
          generation={generation}
          genFailures={genFailures}
          onGenerate={onGenerate}
          onCancelGenerate={onCancelGenerate}
        />
      ) : null}
    </div>
  )
}

function ChoiceEditor({
  draft,
  sub,
  onChange,
}: {
  draft: PaperDraft
  sub: DraftSub
  onChange: (draft: PaperDraft) => void
}): React.JSX.Element | null {
  if (sub.spec.kind !== 'choice') return null
  const spec = sub.spec
  const key: DraftChoiceKey = sub.key?.kind === 'choice' ? sub.key : { kind: 'choice', correct: [] }

  const setOptions = (options: string[]): void => {
    const correct = key.correct.filter((index) => index < options.length)
    onChange(updateSub(draft, sub.id, (current) => ({ ...current, spec: { ...spec, options }, key: { ...key, correct } })))
  }

  const toggleCorrect = (index: number): void => {
    const next = key.correct.includes(index)
      ? key.correct.filter((item) => item !== index)
      : [...key.correct, index].sort((a, b) => a - b)
    onChange(updateSub(draft, sub.id, (current) => ({ ...current, key: { ...key, correct: next } })))
  }

  return (
    <div className="sub-body">
      <div className="inline-row">
        <label className="check-inline">
          <input
            type="checkbox"
            checked={spec.multiple}
            onChange={(event) =>
              onChange(
                updateSub(draft, sub.id, (current) => ({
                  ...current,
                  spec: { ...spec, multiple: event.target.checked },
                  key: {
                    ...key,
                    correct: event.target.checked ? key.correct : key.correct.slice(0, 1),
                  },
                })),
              )
            }
          />
          多选
        </label>
        <label>
          评分规则
          <select
            value={key.scoring ?? 'strict'}
            onChange={(event) =>
              onChange(updateSub(draft, sub.id, (current) => ({
                ...current,
                key: { ...key, scoring: event.target.value as 'strict' | 'partial' },
              })))
            }
          >
            <option value="strict">全对才给分</option>
            <option value="partial">漏选按比例</option>
          </select>
        </label>
      </div>

      <div className="options">
        {spec.options.map((option, index) => (
          <div className="option-row" key={index}>
            <label className="check-inline" title="勾选 = 正确答案">
              <input
                type={spec.multiple ? 'checkbox' : 'radio'}
                name={sub.id}
                checked={key.correct.includes(index)}
                onChange={() => toggleCorrect(index)}
              />
              {String.fromCharCode(65 + index)}
            </label>
            <input
              value={option}
              placeholder={`选项 ${String.fromCharCode(65 + index)}`}
              onChange={(event) => setOptions(spec.options.map((item, i) => (i === index ? event.target.value : item)))}
            />
            <button
              className="ghost"
              type="button"
              disabled={spec.options.length <= 2}
              onClick={() => setOptions(spec.options.filter((_, i) => i !== index))}
            >
              删
            </button>
          </div>
        ))}
      </div>
      <button type="button" onClick={() => setOptions([...spec.options, ''])}>
        ＋ 选项
      </button>
    </div>
  )
}

function BlankEditor({
  draft,
  sub,
  onChange,
}: {
  draft: PaperDraft
  sub: DraftSub
  onChange: (draft: PaperDraft) => void
}): React.JSX.Element | null {
  if (sub.spec.kind !== 'blank') return null
  const spec = sub.spec
  const key: DraftBlankKey = sub.key?.kind === 'blank' ? sub.key : { kind: 'blank', blanks: [] }

  const setBlanks = (count: number): void => {
    const n = Math.max(1, Math.min(20, Math.round(count)))
    const blanks = Array.from({ length: n }, (_, index) => key.blanks[index] ?? { accept: [] })
    onChange(
      updateSub(draft, sub.id, (current) => ({
        ...current,
        spec: { ...spec, blanks: n },
        key: { ...key, blanks },
      })),
    )
  }

  const setAccept = (index: number, text: string): void => {
    const accept = text.split('\n')
    const blanks = Array.from({ length: spec.blanks }, (_, i) => key.blanks[i] ?? { accept: [] })
    blanks[index] = { accept }
    onChange(updateSub(draft, sub.id, (current) => ({ ...current, key: { ...key, blanks } })))
  }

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
          <input type="number" min={1} max={20} value={spec.blanks} onChange={(event) => setBlanks(Number(event.target.value))} />
        </label>
        <label>
          评分规则
          <select
            value={key.scoring ?? 'partial'}
            onChange={(event) =>
              onChange(updateSub(draft, sub.id, (current) => ({
                ...current,
                key: { ...key, scoring: event.target.value as 'strict' | 'partial' },
              })))
            }
          >
            <option value="partial">按空数比例</option>
            <option value="strict">全对才给分</option>
          </select>
        </label>
        <span className="check-group">
          归一化：
          {(['trim', 'ignoreCase', 'fullWidth'] as const).map((value) => (
            <label className="check-inline" key={value}>
              <input type="checkbox" checked={normalize.includes(value)} onChange={() => toggleNormalize(value)} />
              {value === 'trim' ? '去空白' : value === 'ignoreCase' ? '忽略大小写' : '全角转半角'}
            </label>
          ))}
        </span>
      </div>

      <div className="blank-slots">
        {Array.from({ length: spec.blanks }, (_, index) => (
          <label className="blank-slot" key={index}>
            <span>第 {index + 1} 空的可接受答案（一行一个）</span>
            <textarea
              rows={2}
              value={(key.blanks[index]?.accept ?? []).join('\n')}
              placeholder={'O(n)\no(n)'}
              onChange={(event) => setAccept(index, event.target.value)}
            />
          </label>
        ))}
      </div>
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
