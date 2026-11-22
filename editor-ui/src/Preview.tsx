import { useMemo, useState } from 'react'
import { QuestionView } from '@hust-exam/exam-ui'
import type { SourceFile } from '@hust-exam/shared'
import { toQuestion, type PaperDraft } from '@hust-exam/editor-core'
import { questionNumber } from './question-number'

export function Preview({ draft, questionId }: { draft: PaperDraft; questionId: string }): React.JSX.Element {
  const question = useMemo(() => toQuestion(draft, questionId), [draft, questionId])
  const [activePath, setActivePath] = useState<string | null>(null)
  const number = questionNumber(draft, questionId)

  if (question === null) {
    return (
      <aside className="right">
        <div className="right-head">
          <strong>学生视角预览</strong>
          <span className="muted">只读</span>
        </div>
        <div className="empty-hint">题目不存在</div>
      </aside>
    )
  }

  const codeSub = question.subs.find((sub) => sub.answer.kind === 'code')
  const files: SourceFile[] = codeSub !== undefined && codeSub.answer.kind === 'code' ? codeSub.answer.files : []
  const active = files.find((file) => file.path === activePath) ?? files[0]

  return (
    <aside className="right">
      <div className="right-head">
        <strong>学生视角预览</strong>
        <span className="muted">只读</span>
      </div>
      <div className="preview-body">
        <QuestionView question={question} number={number} readOnly />
      </div>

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
    </aside>
  )
}
