import { useState } from 'react'
import {
  DEFAULT_CASE_TIME_LIMIT_MS,
  DEFAULT_JUDGE_TIME_LIMIT_MS,
  DEFAULT_MEMORY_LIMIT_MB,
  addCase,
  removeCase,
  setCaseScore,
  updateSub,
  type DraftCodeSpec,
  type DraftFile,
  type DraftSub,
  type PaperDraft,
  type Scores,
} from '@hust-exam/editor-core'
import { isDesktop } from './bridge'
import { ContextMenu } from './ContextMenu'
import { useDialogs } from './Dialogs'
import { MonacoEditor } from './MonacoEditor'
import { NumberField } from './NumberField'

export interface CodeSubEditorProps {
  draft: PaperDraft
  questionId: string
  sub: DraftSub
  scores: Scores
  /** 右栏「完整输入输出」正在看第几条用例；表格高亮这一行 */
  selectedCase?: number
  onSelectCase?: (index: number) => void
  onChange: (draft: PaperDraft) => void
  onToast: (message: string) => void
  /** 只有正在跑参考解的小问拿得到非 null（父组件已按 subId 过滤） */
  generation: { subId: string; total: number; done: number } | null
  /** 上一次生成里失败的用例：下标 → 原因 */
  genFailures?: Record<number, string>
  onGenerate: (subId: string, indexes?: number[]) => void
  onCancelGenerate: () => void
}

function extOf(language: string): string {
  if (language === 'cpp') return 'cpp'
  if (language === 'python') return 'py'
  return 'c'
}

function uniquePath(files: DraftFile[], base: string, ext: string): string {
  const used = new Set(files.map((file) => file.path.toLowerCase()))
  let n = 1
  let name = `${base}.${ext}`
  while (used.has(name.toLowerCase())) {
    n += 1
    name = `${base}${n}.${ext}`
  }
  return name
}

export function CodeSubEditor({
  draft,
  sub,
  scores,
  selectedCase,
  onSelectCase,
  onChange,
  generation,
  genFailures,
  onGenerate,
  onCancelGenerate,
}: CodeSubEditorProps): React.JSX.Element | null {
  const dialogs = useDialogs()
  // 取消"关掉参考解"时用一次强制重渲染把勾选框拨回去（受控组件自己不会回）
  const [, bump] = useState(0)
  /** 期望输出框的右键菜单：切换「与文本比对 / 只要求不崩溃」 */
  const [expectMenu, setExpectMenu] = useState<{ x: number; y: number; index: number } | null>(null)
  if (sub.spec.kind !== 'code') return null
  const spec = sub.spec
  const ext = extOf(spec.language)
  const reference = spec.reference
  const referenceReady =
    reference !== undefined &&
    reference.files.length > 0 &&
    reference.files.some((file) => file.path === reference.entryFile)
  const canGenerate = isDesktop && referenceReady && spec.cases.length > 0
  const running = generation !== null
  const generateTitle = !isDesktop
    ? '在桌面程序里才能生成'
    : reference === undefined
      ? '先写一份参考解'
      : !referenceReady
        ? '参考解至少一个文件，且入口在文件里'
        : spec.cases.length === 0
          ? '先添加用例'
          : '编译参考解，逐条跑用例并把输出填进「期望输出」'

  const patch = (next: Partial<DraftCodeSpec>): void => {
    onChange(
      updateSub(draft, sub.id, (current) =>
        current.spec.kind === 'code' ? { ...current, spec: { ...current.spec, ...next } } : current,
      ),
    )
  }

  const setFiles = (files: DraftFile[]): void => {
    const entry = files.some((file) => file.path === spec.entryFile) ? spec.entryFile : (files[0]?.path ?? '')
    patch({ files, entryFile: entry })
  }

  const readonlyFiles = spec.files.filter((file) => file.role === 'readonly')
  const editableFiles = spec.files.filter((file) => file.role !== 'readonly')

  const setGroup = (role: 'readonly' | 'editable', files: DraftFile[]): void => {
    setFiles(role === 'readonly' ? [...files, ...editableFiles] : [...readonlyFiles, ...files])
  }

  return (
    <div className="sub-body code-body">
      <div className="inline-row">
        <label>
          语言
          <select value={spec.language} onChange={(event) => patch({ language: event.target.value })}>
            <option value="c">C</option>
            <option value="cpp">C++</option>
            <option value="python">Python</option>
          </select>
        </label>
        <label>
          入口
          <select value={spec.entryFile} onChange={(event) => patch({ entryFile: event.target.value })}>
            {!spec.files.some((file) => file.path === spec.entryFile) ? (
              <option value={spec.entryFile}>（入口不在文件里）</option>
            ) : null}
            {spec.files.map((file) => (
              <option key={file.path} value={file.path}>
                {file.path}
              </option>
            ))}
          </select>
        </label>
      </div>

      <FileGroup
        title="只读源码区"
        files={readonlyFiles}
        entryFile={spec.entryFile}
        language={spec.language}
        onFiles={(files) => setGroup('readonly', files)}
        onAdd={() => setGroup('readonly', [...readonlyFiles, { path: uniquePath(spec.files, 'util', ext), content: '', role: 'readonly' }])}
      />

      <FileGroup
        title="学生工作区"
        files={editableFiles}
        entryFile={spec.entryFile}
        language={spec.language}
        onFiles={(files) => setGroup('editable', files)}
        onAdd={() => setGroup('editable', [...editableFiles, { path: uniquePath(spec.files, 'file', ext), content: '', role: 'editable' }])}
      />

      <div className="form-grid four">
        <label className="field">
          <span>展示用例时限（ms）</span>
          <NumberField
            value={spec.timeLimitMs}
            min={1}
            max={60000}
            allowEmpty
            placeholder={String(DEFAULT_CASE_TIME_LIMIT_MS)}
            onChange={(next) => patch({ timeLimitMs: next })}
          />
        </label>
        <label className="field">
          <span>判题时限（ms）</span>
          <NumberField
            value={spec.judgeTimeLimitMs}
            min={1}
            max={60000}
            allowEmpty
            placeholder={String(DEFAULT_JUDGE_TIME_LIMIT_MS)}
            onChange={(next) => patch({ judgeTimeLimitMs: next })}
          />
        </label>
        <label className="field">
          <span>内存上限（MB）</span>
          <NumberField
            value={spec.memoryLimitMb}
            min={1}
            allowEmpty
            placeholder={String(DEFAULT_MEMORY_LIMIT_MB)}
            onChange={(next) => patch({ memoryLimitMb: next })}
          />
        </label>
        <label className="field">
          <span>评分规则</span>
          <select
            value={spec.scoring ?? 'partial'}
            onChange={(event) => patch({ scoring: event.target.value as 'strict' | 'partial' })}
          >
            <option value="partial">按用例分值</option>
            <option value="strict">全过才给分</option>
          </select>
        </label>
      </div>

      <div className="pane-actions">
        <button
          className="ghost"
          type="button"
          title={`展示 ${DEFAULT_CASE_TIME_LIMIT_MS} ms / 判题 ${DEFAULT_JUDGE_TIME_LIMIT_MS} ms / 内存 ${DEFAULT_MEMORY_LIMIT_MB} MB`}
          onClick={() =>
            patch({
              timeLimitMs: DEFAULT_CASE_TIME_LIMIT_MS,
              judgeTimeLimitMs: DEFAULT_JUDGE_TIME_LIMIT_MS,
              memoryLimitMb: DEFAULT_MEMORY_LIMIT_MB,
            })
          }
        >
          恢复默认
        </button>
      </div>

      <div className="section-head">
        <h4>运行用例</h4>
        <div className="pane-actions">
          <button type="button" onClick={() => onChange(addCase(draft, sub.id))}>
            ＋ 添加用例
          </button>
          <button type="button" disabled={!canGenerate || running} title={generateTitle} onClick={() => onGenerate(sub.id)}>
            {running ? `生成中… ${generation?.done ?? 0}/${generation?.total ?? 0}` : '用参考解生成期望输出'}
          </button>
          {running ? (
            <button className="ghost" type="button" onClick={onCancelGenerate}>
              取消
            </button>
          ) : null}
        </div>
      </div>

      <div className="case-table">
        <div className="case-row case-head">
          <span>展示</span>
          <span>名称</span>
          <span>输入</span>
          <span>期望输出</span>
          <span>分值</span>
          <span />
          <span />
        </div>
        {spec.cases.map((item, index) => {
          const failure = genFailures?.[index]
          return (
            <div className={`case-row${selectedCase === index ? ' is-selected' : ''}`} key={`${sub.id}-${index}`}>
              <span className="check-inline" title="勾选 = 学生考试时能看到/能跑">
                <input
                  type="checkbox"
                  aria-label={`${item.name} 是否给学生看`}
                  checked={item.visible}
                  onChange={(event) =>
                    patch({
                      cases: spec.cases.map((current, i) => (i === index ? { ...current, visible: event.target.checked } : current)),
                    })
                  }
                />
              </span>
              <input
                value={item.name}
                onChange={(event) =>
                  patch({ cases: spec.cases.map((current, i) => (i === index ? { ...current, name: event.target.value } : current)) })
                }
              />
              <textarea
                rows={2}
                value={item.stdin}
                onFocus={() => onSelectCase?.(index)}
                onChange={(event) =>
                  patch({ cases: spec.cases.map((current, i) => (i === index ? { ...current, stdin: event.target.value } : current)) })
                }
              />
              {item.expect === 'no-crash' ? (
                <button
                  type="button"
                  className="ghost case-nocrash"
                  title="这类用例只要求程序不崩溃，不比对输出（右键可改回）"
                  onClick={() => onSelectCase?.(index)}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    setExpectMenu({ x: event.clientX, y: event.clientY, index })
                  }}
                >
                  不崩溃
                </button>
              ) : (
                <textarea
                  rows={2}
                  value={item.expectedStdout ?? ''}
                  placeholder={failure !== undefined ? `失败：${failure}` : '未填'}
                  title={failure ?? undefined}
                  onFocus={() => onSelectCase?.(index)}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    setExpectMenu({ x: event.clientX, y: event.clientY, index })
                  }}
                  onChange={(event) =>
                    patch({
                      cases: spec.cases.map((current, i) =>
                        i === index ? { ...current, expectedStdout: event.target.value } : current,
                      ),
                    })
                  }
                />
              )}
              <NumberField
                className="narrow"
                value={item.manualScore}
                min={0}
                allowEmpty
                placeholder={String(scores.cases[`${sub.id}#${index}`] ?? 0)}
                onChange={(next) => onChange(setCaseScore(draft, sub.id, index, next))}
              />
              <button
                className="ghost"
                type="button"
                disabled={!canGenerate || running}
                title={generateTitle}
                onClick={() => onGenerate(sub.id, [index])}
              >
                生成
              </button>
              <button className="ghost" type="button" onClick={() => onChange(removeCase(draft, sub.id, index))}>
                删
              </button>
            </div>
          )
        })}
      </div>

      <div className="switch-row">
        <input
          type="checkbox"
          aria-label="参考解"
          checked={spec.reference !== undefined}
          onChange={(event) => {
            if (event.target.checked) {
              const path = `solution.${ext}`
              patch({ reference: { files: [{ path, content: '', role: 'editable' }], entryFile: path } })
              return
            }
            // 关掉就等于删掉这组文件：有内容时先问一句（误点一下不至于丢东西）
            const hasContent = (spec.reference?.files ?? []).some((file) => file.content.trim() !== '')
            if (!hasContent) {
              patch({ reference: undefined })
              return
            }
            void (async () => {
              const ok = await dialogs.confirm({
                title: '关掉参考解？',
                message: '参考解里的文件会一起删掉，撤不回来。',
                confirmText: '删掉',
                danger: true,
              })
              if (ok) patch({ reference: undefined })
              else bump((value) => value + 1)
            })()
          }}
        />
        <span className="switch-text">
          <strong>参考解</strong>
          <small>仅用于自动生成期望输入，不导出。</small>
        </span>
      </div>

      {spec.reference !== undefined ? (
        <div className="reference">
          <FileGroup
            title="参考解文件"
            files={spec.reference.files}
            entryFile={spec.reference.entryFile}
            language={spec.language}
            onFiles={(files) => patch({ reference: { files, entryFile: spec.reference?.entryFile ?? '' } })}
            onAdd={() =>
              patch({
                reference: {
                  files: [
                    ...(spec.reference?.files ?? []),
                    { path: uniquePath(spec.reference?.files ?? [], 'solution', ext), content: '', role: 'editable' },
                  ],
                  entryFile: spec.reference?.entryFile ?? '',
                },
              })
            }
          />
          <div className="inline-row">
            <label>
              参考解入口
              <select
                value={spec.reference.entryFile}
                onChange={(event) => patch({ reference: { files: spec.reference?.files ?? [], entryFile: event.target.value } })}
              >
                {spec.reference.files.map((file) => (
                  <option key={file.path} value={file.path}>
                    {file.path}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      ) : null}

      {expectMenu !== null ? (
        <ContextMenu
          x={expectMenu.x}
          y={expectMenu.y}
          entries={[
            {
              label:
                spec.cases[expectMenu.index]?.expect === 'no-crash'
                  ? '改回「与文本比对」'
                  : '切换为「只要求不崩溃」',
              onSelect: () => {
                const target = expectMenu.index
                patch({
                  cases: spec.cases.map((current, i) =>
                    i === target
                      ? current.expect === 'no-crash'
                        ? { ...current, expect: undefined }
                        : { ...current, expect: 'no-crash' as const }
                      : current,
                  ),
                })
              },
            },
          ]}
          onClose={() => setExpectMenu(null)}
        />
      ) : null}
    </div>
  )
}

function FileGroup({
  title,
  files,
  entryFile,
  language,
  onFiles,
  onAdd,
}: {
  title: string
  files: DraftFile[]
  entryFile: string
  language: string
  onFiles: (files: DraftFile[]) => void
  onAdd: () => void
}): React.JSX.Element {
  return (
    <div className="file-group">
      <div className="file-group-head">
        <strong>{title}</strong>
      </div>

      {files.length === 0 ? <div className="empty-hint">还没有文件。</div> : null}

      {files.map((file, index) => (
        <div className="file-row" key={index}>
          <div className="file-row-head">
            <input
              className="path-input"
              value={file.path}
              onChange={(event) => {
                const nextPath = event.target.value
                onFiles(files.map((item, i) => (i === index ? { ...item, path: nextPath } : item)))
              }}
            />
            {file.path === entryFile ? <span className="tag entry">入口</span> : null}
            <button className="ghost" type="button" onClick={() => onFiles(files.filter((_, i) => i !== index))}>
              删除
            </button>
          </div>
          <MonacoEditor
            value={file.content}
            language={language}
            minHeight={150}
            onChange={(content) => onFiles(files.map((item, i) => (i === index ? { ...item, content } : item)))}
          />
        </div>
      ))}

      <button type="button" onClick={onAdd}>
        ＋ 文件
      </button>
    </div>
  )
}
