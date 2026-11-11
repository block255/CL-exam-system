/** 预设用例表：每组一行摘要，展开看输入/期望/实际 */
import { useState } from 'react'
import type { CaseResult, CaseStatus } from '../engine/useRun'

const STATUS_MARK: Record<CaseStatus, string> = {
  pending: '○',
  running: '◐',
  pass: '✓',
  diff: '✗',
  timeout: '⏱',
  crash: '💥',
  'build-failed': '⚠',
}

const STATUS_TEXT: Record<CaseStatus, string> = {
  pending: '待运行',
  running: '运行中',
  pass: '通过',
  diff: '差异',
  timeout: '超时',
  crash: '异常',
  'build-failed': '编译失败',
}

function oneLine(text: string): string {
  const flat = text.replace(/\r?\n/g, '⏎')
  return flat.length > 32 ? `${flat.slice(0, 32)}…` : flat
}

export interface CaseTableProps {
  cases: CaseResult[]
}

export default function CaseTable({ cases }: CaseTableProps) {
  const [openIndex, setOpenIndex] = useState<number | null>(null)

  if (cases.length === 0) {
    return <div className="wb-term-empty">点「运行测试（预设）」跑本题附带的用例；判分在服务端，这里只给差异提示。</div>
  }

  return (
    <div className="wb-cases">
      {cases.map((item, index) => {
        const open = openIndex === index
        return (
          <div key={`${item.name}-${index}`} className={`wb-case is-${item.status}`}>
            <button type="button" className="wb-case-row" onClick={() => setOpenIndex(open ? null : index)}>
              <span className="wb-case-mark">{STATUS_MARK[item.status]}</span>
              <span className="wb-case-name">{item.name}</span>
              <span className="wb-case-in">输入 {oneLine(item.stdin)}</span>
              <span className="wb-case-verdict">{STATUS_TEXT[item.status]}</span>
              {item.durationMs !== undefined && <span className="wb-case-ms">{item.durationMs} ms</span>}
            </button>

            {open && (
              <div className="wb-case-detail">
                <div className="wb-case-line">
                  <span className="wb-case-label">输入</span>
                  <pre>{item.stdin === '' ? '（无）' : item.stdin}</pre>
                </div>
                <div className="wb-case-line">
                  <span className="wb-case-label">期望</span>
                  <pre>{item.expected === '' ? '（无）' : item.expected}</pre>
                </div>
                <div className="wb-case-line">
                  <span className="wb-case-label">实际</span>
                  <pre>{item.actual === '' ? '（无输出）' : item.actual}</pre>
                </div>
                {item.hint !== undefined && <div className="wb-case-hint">{item.hint}</div>}
                {item.exitLabel !== undefined && <div className="wb-case-exit">{item.exitLabel}</div>}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
