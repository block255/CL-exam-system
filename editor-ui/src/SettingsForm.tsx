import type { ExamPolicy, PolicyField } from '@hust-exam/shared'
import { whyOff } from '@hust-exam/shared'
import { setDefaultLanguage, setPolicyField, type PaperDraft } from '@hust-exam/editor-core'

const LABELS: Record<PolicyField, string> = {
  compile: '开放编译',
  run: '开放运行',
  test: '运行用例',
  debug: '开放调试',
  hint: '语言智能',
  completion: '代码补全',
  diagnostics: '编译诊断',
  diff: '期望与实际对比',
  drawer: '常驻编辑器',
  gate: '阶段门控',
  languages: '语言类型',
}

const LANGUAGE_NAMES: Record<string, string> = {
  c: 'C',
  cpp: 'C++',
  python: 'Python',
}

export interface SettingsFormProps {
  draft: PaperDraft
  mode: 'init' | 'edit'
  onChange: (draft: PaperDraft) => void
  onLanguage?: (language: string) => void
  onCreate?: () => void
  onCancel?: () => void
}

export function SettingsForm({
  draft,
  mode,
  onChange,
  onLanguage,
  onCreate,
  onCancel,
}: SettingsFormProps): React.JSX.Element {
  const policy = draft.policy
  const setPolicy = <K extends PolicyField>(field: K, value: ExamPolicy[K]): void => {
    onChange(setPolicyField(draft, field, value))
  }

  const reason = (field: PolicyField): string | null => {
    const dep = whyOff(policy, field)
    return dep === null ? null : `需要先开启「${LABELS[dep]}」`
  }

  const runTestOn = policy.run && policy.test
  const setRunTest = (on: boolean): void => {
    if (on) onChange(setPolicyField(setPolicyField(draft, 'run', true), 'test', true))
    else onChange(setPolicyField(draft, 'run', false))
  }

  const patchMeta = (patch: Partial<PaperDraft['meta']>): void => {
    onChange({ ...draft, meta: { ...draft.meta, ...patch } })
  }

  const changeLanguage = (language: string): void => {
    if (onLanguage !== undefined) onLanguage(language)
    else onChange(setDefaultLanguage(draft, language))
  }

  return (
    <div className="settings">
      <div className="settings-head">
        <div>
          <h1>{mode === 'init' ? '试卷设定' : '试卷设定变量'}</h1>
          <p className="muted">
            {mode === 'init'
              ? '先定整卷的设定，再点「创建试卷」进内容编辑。'
              : '改了即时生效；左栏第一项随时可以回到这里。'}
          </p>
        </div>
      </div>

      <section className="card">
        <div className="card-title">基本</div>
        <label className="field">
          <span>试卷标题</span>
          <input
            value={draft.meta.title}
            placeholder="例如：2026 春 C 语言期中上机考试"
            onChange={(event) => patchMeta({ title: event.target.value })}
          />
        </label>
        <label className="field short">
          <span>默认时长（分钟）</span>
          <input
            type="number"
            min={1}
            max={600}
            value={draft.meta.durationMin}
            onChange={(event) => {
              const value = Number(event.target.value)
              if (Number.isFinite(value)) patchMeta({ durationMin: Math.round(value) })
            }}
          />
        </label>
      </section>

      <section className="card">
        <div className="card-title">试卷全局</div>

        <label className="field">
          <span>语言类型</span>
          <select value={draft.meta.defaultLanguage} onChange={(event) => changeLanguage(event.target.value)}>
            {Object.entries(LANGUAGE_NAMES).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <small className="hint">只影响之后新建的题；已有题目的语言不变。</small>
        </label>

        <div className="switch-row">
          <input
            type="checkbox"
            aria-label="阶段门控"
            checked={policy.gate}
            onChange={(event) => setPolicy('gate', event.target.checked)}
          />
          <span className="switch-text">
            <strong>阶段门控</strong>
            <small>可在任意一段前加一道门：没过门之前，这一段和后面的题都进不去；过门之后，前面的段只读。</small>
          </span>
        </div>

        <div className={`switch-row${reason('drawer') === null ? '' : ' disabled'}`} title={reason('drawer') ?? ''}>
          <input
            type="checkbox"
            aria-label="常驻编辑器"
            checked={policy.drawer}
            disabled={reason('drawer') !== null}
            onChange={(event) => setPolicy('drawer', event.target.checked)}
          />
          <span className="switch-text">
            <strong>常驻编辑器</strong>
            <small>开启后，非编程题也可以用抽屉唤出编辑器；依赖「开放编译」。</small>
            {reason('drawer') !== null ? <small className="hint">{reason('drawer')}</small> : null}
          </span>
        </div>
      </section>

      <section className="card">
        <div className="card-title">编程题</div>

        <div className="switch-row">
          <input
            type="checkbox"
            aria-label="开放编译"
            checked={policy.compile}
            onChange={(event) => setPolicy('compile', event.target.checked)}
          />
          <span className="switch-text">
            <strong>开放编译</strong>
            <small>关闭后，运行 / 调试 / 诊断 / 常驻编辑器一并关闭。</small>
          </span>
        </div>

        <div className={`switch-row${reason('run') === null ? '' : ' disabled'}`} title={reason('run') ?? ''}>
          <input
            type="checkbox"
            aria-label="开放运行（含用例）"
            checked={runTestOn}
            disabled={reason('run') !== null}
            onChange={(event) => setRunTest(event.target.checked)}
          />
          <span className="switch-text">
            <strong>开放运行（含用例）</strong>
            <small>一个开关同时管自定义运行与题目自带的展示用例。</small>
            {reason('run') !== null ? <small className="hint">{reason('run')}</small> : null}
          </span>
        </div>

        <div className={`switch-row${reason('debug') === null ? '' : ' disabled'}`} title={reason('debug') ?? ''}>
          <input
            type="checkbox"
            aria-label="开放调试"
            checked={policy.debug}
            disabled={reason('debug') !== null}
            onChange={(event) => setPolicy('debug', event.target.checked)}
          />
          <span className="switch-text">
            <strong>开放调试</strong>
            <small>断点、单步、变量；依赖「开放编译」。</small>
            {reason('debug') !== null ? <small className="hint">{reason('debug')}</small> : null}
          </span>
        </div>

        <div className="switch-row">
          <input
            type="checkbox"
            aria-label="语言智能"
            checked={policy.hint}
            onChange={(event) => setPolicy('hint', event.target.checked)}
          />
          <span className="switch-text">
            <strong>语言智能</strong>
            <small>补全 / 悬停 / 跳转的总开关。</small>
          </span>
        </div>

        <div className={`switch-row${reason('completion') === null ? '' : ' disabled'}`} title={reason('completion') ?? ''}>
          <input
            type="checkbox"
            aria-label="代码补全"
            checked={policy.completion}
            disabled={reason('completion') !== null}
            onChange={(event) => setPolicy('completion', event.target.checked)}
          />
          <span className="switch-text">
            <strong>代码补全</strong>
            <small>语言智能的子集。</small>
            {reason('completion') !== null ? <small className="hint">{reason('completion')}</small> : null}
          </span>
        </div>

        <label className={`field${reason('diagnostics') === null ? '' : ' disabled'}`} title={reason('diagnostics') ?? ''}>
          <span>编译诊断</span>
          <select
            value={policy.diagnostics}
            disabled={reason('diagnostics') !== null}
            onChange={(event) => setPolicy('diagnostics', event.target.value as ExamPolicy['diagnostics'])}
          >
            <option value="all">显示完整错误</option>
            <option value="none">只告成败</option>
          </select>
          {reason('diagnostics') !== null ? <small className="hint">{reason('diagnostics')}</small> : null}
        </label>

        <label className={`field${reason('diff') === null ? '' : ' disabled'}`} title={reason('diff') ?? ''}>
          <span>期望与实际对比</span>
          <select
            value={policy.diff}
            disabled={reason('diff') !== null}
            onChange={(event) => setPolicy('diff', event.target.value as ExamPolicy['diff'])}
          >
            <option value="detail">标出差异位置</option>
            <option value="verdict">只告通过与否</option>
          </select>
          <small className="hint">用例运行后，期望输出与实际输出的比较详细程度。</small>
          {reason('diff') !== null ? <small className="hint">{reason('diff')}</small> : null}
        </label>
      </section>

      <div className="settings-actions">
        {mode === 'init' ? (
          <>
            <button type="button" onClick={onCancel}>
              取消
            </button>
            <button className="primary" type="button" onClick={onCreate}>
              创建试卷
            </button>
          </>
        ) : (
          <span className="hint">改了即时生效；导出前会按这里的值写进 paper。</span>
        )}
      </div>
    </div>
  )
}
