/**
 * 右栏「学生视角」的内容：题面 + 初始文件 + 展示用例。
 *
 * 外层（aside / 页签）在 `RightPanel`；这里只画内容，方便「完整输入/输出」页签复用同一块右栏。
 */
import { useMemo, useState } from 'react'
import { QuestionView } from '@hust-exam/exam-ui'
import type { PresetCase, SourceFile } from '@hust-exam/shared'
import { toQuestion, type PaperDraft } from '@hust-exam/editor-core'
import { questionNumber } from './question-number'

function PresetList({ presets }: { presets: PresetCase[] }): React.JSX.Element {
  return (
    <div className="preview-presets">
      <div className="preview-presets-head">展示用例（{presets.length} 条，学生能跑）</div>
      {presets.map((preset, index) => (
        <div className="preview-preset" key={`${preset.name}-${index}`}>
          <div className="preview-preset-name">
            {index + 1}. {preset.name}
            {preset.expect === 'no-crash' ? <span className="tag">只要求不崩溃</span> : null}
          </div>
          <div className="preview-preset-row">
            <span>输入</span>
            <pre>{preset.stdin === '' ? '（无）' : preset.stdin}</pre>
          </div>
          <div className="preview-preset-row">
            <span>期望</span>
            <pre>
              {preset.expect === 'no-crash'
                ? '（只要求不崩溃，不比对输出）'
                : preset.expectedStdout === ''
                  ? '（无输出）'
                  : preset.expectedStdout}
            </pre>
          </div>
        </div>
      ))}
    </div>
  )
}

export function PreviewBody({ draft, questionId }: { draft: PaperDraft; questionId: string }): React.JSX.Element {
  const question = useMemo(() => toQuestion(draft, questionId), [draft, questionId])
  const [activePath, setActivePath] = useState<string | null>(null)
  const number = questionNumber(draft, questionId)

  if (question === null) return <div className="empty-hint">题目不存在</div>

  const codeSub = question.subs.find((sub) => sub.answer.kind === 'code')
  const files: SourceFile[] = codeSub !== undefined && codeSub.answer.kind === 'code' ? codeSub.answer.files : []
  const presets: PresetCase[] =
    codeSub !== undefined && codeSub.answer.kind === 'code' ? (codeSub.answer.presets ?? []) : []
  const active = files.find((file) => file.path === activePath) ?? files[0]

  return (
    <>
      <div className="preview-body">
        <QuestionView question={question} number={number} readOnly />
      </div>

      {presets.length > 0 ? <PresetList presets={presets} /> : null}

      {files.length > 0 ? (
        <div className="initial-files">
          <div className="initial-files-head">初始文件（只读预览）</div>
          <div className="file-tabs">
            {files.map((file) => (
              <button
                key={file.path}
                type="button"
                className={`file-tab${active?.path === file.path ? ' active' : ''}`}
                onClick={() => setActivePath(file.path)}
              >
                {file.role === 'readonly' ? '🔒 ' : ''}
                {file.path}
              </button>
            ))}
          </div>
          <pre className="file-preview">{active?.content !== undefined && active.content !== '' ? active.content : '（空白）'}</pre>
        </div>
      ) : null}
    </>
  )
}
