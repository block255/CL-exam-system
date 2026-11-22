/**
 * 右栏「完整输入/输出」：把当前选中的用例放大编辑。
 *
 * 为什么要有这一页：表格里的输入/输出列只有 200px 左右，长输出（比如一整页数字）
 * 在格子里既看不全也不好改。这里用右栏的宽度放两块大文本框，按内容宽高自动缩字号
 * （最低 10px，再放不下就滚动），平时仍然在表格里改。
 */
import { useLayoutEffect, useRef, useState } from 'react'
import {
  updateSub,
  type DraftCase,
  type DraftSub,
  type PaperDraft,
} from '@hust-exam/editor-core'
import type { CaseExpect } from '@hust-exam/shared'
import { ContextMenu } from './ContextMenu'

export interface CasePaneProps {
  draft: PaperDraft
  sub: DraftSub
  caseIndex: number
  onCaseIndex: (index: number) => void
  onChange: (draft: PaperDraft) => void
}

const BASE_FONT = 13
const MIN_FONT = 10

function AutoTextarea({
  value,
  placeholder,
  onChange,
  onContextMenu,
}: {
  value: string
  placeholder?: string
  onChange: (value: string) => void
  onContextMenu?: (event: React.MouseEvent<HTMLTextAreaElement>) => void
}): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement | null>(null)
  const [fontSize, setFontSize] = useState(BASE_FONT)

  useLayoutEffect(() => {
    const element = ref.current
    if (element === null) return

    const fit = (): void => {
      const style = window.getComputedStyle(element)
      const paddingX = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight)
      const paddingY = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom)
      const width = element.clientWidth - paddingX
      const height = element.clientHeight - paddingY
      if (width <= 0 || height <= 0) return

      const context = document.createElement('canvas').getContext('2d')
      if (context === null) return
      context.font = `${BASE_FONT}px "Cascadia Code", Consolas, monospace`
      const lines = value === '' ? [''] : value.split('\n')
      let longest = 1
      for (const line of lines) longest = Math.max(longest, context.measureText(line).width)

      const lineHeight = BASE_FONT * 1.5
      const scale = Math.min(1, width / longest, height / (lines.length * lineHeight))
      const next = Math.max(MIN_FONT, Math.round(BASE_FONT * scale * 10) / 10)
      setFontSize((current) => (current === next ? current : next))
    }

    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => observer.disconnect()
  }, [value])

  return (
    <textarea
      ref={ref}
      className="case-big-text"
      style={{ fontSize }}
      value={value}
      placeholder={placeholder}
      spellCheck={false}
      wrap="off"
      onChange={(event) => onChange(event.target.value)}
      onContextMenu={onContextMenu}
    />
  )
}

export function CasePane({ draft, sub, caseIndex, onCaseIndex, onChange }: CasePaneProps): React.JSX.Element {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const spec = sub.spec
  if (spec.kind !== 'code') return <div className="empty-hint">这道题没有编程小问。</div>
  const cases = spec.cases
  if (cases.length === 0) return <div className="empty-hint">还没有用例。先在中间「运行用例」里添加。</div>

  const index = Math.min(Math.max(caseIndex, 0), cases.length - 1)
  const item = cases[index]
  if (item === undefined) return <div className="empty-hint">用例不存在。</div>

  const patchCase = (patch: Partial<DraftCase>): void => {
    onChange(
      updateSub(draft, sub.id, (current) => {
        if (current.spec.kind !== 'code') return current
        return {
          ...current,
          spec: {
            ...current.spec,
            cases: current.spec.cases.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)),
          },
        }
      }),
    )
  }

  const noCrash = item.expect === 'no-crash'
  const setExpect = (expect: CaseExpect): void => {
    patchCase(expect === 'no-crash' ? { expect: 'no-crash' } : { expect: undefined })
  }

  return (
    <div className="case-pane">
      <div className="case-pane-nav">
        <button
          className="ghost"
          type="button"
          disabled={index <= 0}
          aria-label="上一条用例"
          onClick={() => onCaseIndex(index - 1)}
        >
          ‹
        </button>
        <select value={index} onChange={(event) => onCaseIndex(Number(event.target.value))}>
          {cases.map((entry, i) => (
            <option key={`${entry.name}-${i}`} value={i}>
              {i + 1}. {entry.name}
            </option>
          ))}
        </select>
        <span className="muted">
          {index + 1} / {cases.length}
        </span>
        <button
          className="ghost"
          type="button"
          disabled={index >= cases.length - 1}
          aria-label="下一条用例"
          onClick={() => onCaseIndex(index + 1)}
        >
          ›
        </button>
      </div>

      <div className="case-pane-field">
        <span>输入（stdin）</span>
        <AutoTextarea value={item.stdin} placeholder="程序的标准输入；没有就留空" onChange={(value) => patchCase({ stdin: value })} />
      </div>

      <div className="case-pane-field">
        <div className="case-pane-field-head">
          <span>期望输出</span>
          <select
            className="case-expect-mode"
            value={noCrash ? 'no-crash' : 'stdout'}
            title="这条用例怎么判"
            onChange={(event) => setExpect(event.target.value as CaseExpect)}
          >
            <option value="stdout">与文本比对</option>
            <option value="no-crash">只要求不崩溃</option>
          </select>
        </div>
        {noCrash ? (
          <div
            className="case-pane-note"
            onContextMenu={(event) => {
              event.preventDefault()
              setMenu({ x: event.clientX, y: event.clientY })
            }}
          >
            这类用例只要程序正常跑完（不崩溃、不超时、不超内存）就算过，程序输出什么、退出码是几都不影响。
          </div>
        ) : (
          <AutoTextarea
            value={item.expectedStdout ?? ''}
            placeholder="未填：这里就是期望输出；留空 = 要求不输出任何内容"
            onChange={(value) => patchCase({ expectedStdout: value })}
            onContextMenu={(event) => {
              event.preventDefault()
              setMenu({ x: event.clientX, y: event.clientY })
            }}
          />
        )}
      </div>

      {menu !== null ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          entries={[
            {
              label: noCrash ? '改回「与文本比对」' : '切换为「只要求不崩溃」',
              onSelect: () => setExpect(noCrash ? 'stdout' : 'no-crash'),
            },
          ]}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  )
}
