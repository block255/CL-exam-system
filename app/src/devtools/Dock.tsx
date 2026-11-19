/**
 * 调试面板 —— **只有 debug 版编译进产物**（ADR-040 / `功能与策略.md` §11）。
 *
 * 位置：左下角的「调试」小标签，点开是一张浮动卡片。登录页、待考页、考试页都在——
 * 全屏锁定从登录页就开始了，只挂在答题页等于解不开。
 *
 * 里面只有两件事：
 *  1. 12 个策略变量，逐行给全四要素：**人话名（变量名）+ 值 + 来源层 + 不生效原因**
 *  2. 退出全屏锁定（只管窗口那一层；前面的题能不能改归 `policy.gate`）
 *
 * **快捷键与审计都写在这里**，不写进 `App`：分发版把整个模块剔掉时，监听器与
 * `kiosk-unlocked` / `policy-override` 这些字也一起消失（判据见 §11 末）。
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  POLICY_FIELDS,
  POLICY_LABELS,
  policyFieldOn,
  whyOff,
  type ExamPolicy,
  type PolicyField,
} from '@hust-exam/shared'
import { recordAudit } from '../audit/audit'
import type { PolicyView } from '../policy/policy'

/** 语言包目前就这三门（`runner-core/languages/`）；加语言时这里一起加 */
const KNOWN_LANGUAGES = ['c', 'cpp', 'python'] as const

export interface DockProps {
  /** 生效策略：值 + 每个字段的来源层 */
  view: PolicyView
  /** 本地覆盖（面板自己不改状态，交给上层） */
  override: Partial<ExamPolicy>
  onOverrideChange: (field: PolicyField, value: ExamPolicy[PolicyField] | undefined) => void
  /** 已经退出过全屏锁定 */
  lockOff: boolean
  onUnlock: () => void
}

export default function Dock({ view, override, onOverrideChange, lockOff, onUnlock }: DockProps) {
  const [open, setOpen] = useState(false)

  const unlock = useCallback(() => {
    if (lockOff) return
    // 先记再解：万一之后崩了，卷子里也有"他退过锁定"这条事实
    recordAudit('kiosk-unlocked')
    onUnlock()
  }, [lockOff, onUnlock])

  // 加速键（按钮才是主入口，这两个给熟手）：Ctrl+Shift+F9 开合、Ctrl+Shift+F10 退出锁定
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return
      if (event.key === 'F9') {
        event.preventDefault()
        setOpen((value) => !value)
      } else if (event.key === 'F10') {
        event.preventDefault()
        unlock()
      }
    }
    // 捕获阶段：抢在 Monaco 与页面自己的键位之前
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [unlock])

  const change = (field: PolicyField, value: ExamPolicy[PolicyField] | undefined): void => {
    recordAudit('policy-override', { action: field })
    onOverrideChange(field, value)
  }

  return (
    <>
      <button
        type="button"
        className={`dbg-tab${open ? ' is-open' : ''}`}
        title="调试面板（Ctrl+Shift+F9）"
        onClick={() => setOpen((value) => !value)}
      >
        调试
      </button>

      {open ? (
        <aside className="dbg-panel">
          <header className="dbg-head">
            <span className="dbg-title">调试面板</span>
            <button type="button" className="dbg-close" title="关闭（Ctrl+Shift+F9）" onClick={() => setOpen(false)}>
              ×
            </button>
          </header>

          <div className="dbg-lock">
            <button type="button" className="dbg-unlock" disabled={lockOff} onClick={unlock}>
              {lockOff ? '已退出全屏锁定' : '退出全屏锁定'}
            </button>
            <p className="dbg-note">只管窗口（全屏 / 置顶 / 拒绝关闭）。前面的题能不能改归「阶段门控」。</p>
          </div>

          <ul className="dbg-list">
            {POLICY_FIELDS.map((field) => (
              <li key={field} className="dbg-row">
                <label className="dbg-name">
                  {POLICY_LABELS[field]}
                  <em>（{field}）</em>
                </label>
                <span className="dbg-control">{controlOf(field, view.policy[field], change)}</span>
                <span className="dbg-from">来自：{view.sources[field]}</span>
                {override[field] === undefined ? null : (
                  <button
                    type="button"
                    className="dbg-reset"
                    title="撤掉这一项的本地覆盖"
                    onClick={() => change(field, undefined)}
                  >
                    ↺
                  </button>
                )}
                {!policyFieldOn(view.policy, field) && whyOff(view.policy, field) !== null ? (
                  <span className="dbg-why">⚠ 因 {POLICY_LABELS[whyOff(view.policy, field)!]} 关闭而不生效</span>
                ) : null}
              </li>
            ))}
          </ul>

          <p className="dbg-note">覆盖只活在这次运行里：刷新就回试卷设定。改过的会在交卷包里留痕（`debugOverride`）。</p>
        </aside>
      ) : null}
    </>
  )
}

/** 值控件：布尔给勾选框，两档枚举给下拉，语言给三个勾选框 */
function controlOf(
  field: PolicyField,
  value: ExamPolicy[PolicyField],
  change: (field: PolicyField, value: ExamPolicy[PolicyField] | undefined) => void,
): ReactNode {
  if (field === 'diagnostics') {
    return (
      <select value={value === 'none' ? 'none' : 'all'} onChange={(event) => change(field, event.target.value === 'none' ? 'none' : 'all')}>
        <option value="all">all（原文与标记）</option>
        <option value="none">none（只告成败）</option>
      </select>
    )
  }
  if (field === 'diff') {
    return (
      <select
        value={value === 'verdict' ? 'verdict' : 'detail'}
        onChange={(event) => change(field, event.target.value === 'verdict' ? 'verdict' : 'detail')}
      >
        <option value="detail">detail（色块定位差异）</option>
        <option value="verdict">verdict（只告通过与否）</option>
      </select>
    )
  }
  if (field === 'languages') {
    const current = Array.isArray(value) ? (value as string[]) : []
    return (
      <span className="dbg-langs">
        {KNOWN_LANGUAGES.map((language) => (
          <label key={language}>
            <input
              type="checkbox"
              checked={current.includes(language)}
              onChange={(event) =>
                change(
                  field,
                  event.target.checked ? [...current, language] : current.filter((item) => item !== language),
                )
              }
            />
            {language}
          </label>
        ))}
      </span>
    )
  }
  return <input type="checkbox" checked={value === true} onChange={(event) => change(field, event.target.checked)} />
}
