/** 预设用例表：每组一行摘要，展开看输入与**色块标出的差异** */
import { useState } from 'react'
import type { CaseResult, CaseStatus } from '../engine/useRun'
import type { DiffSegment } from '../engine/compare'
import { usePolicy } from '../policy/policy'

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

/**
 * 差异段渲染。
 * 空格在等宽字体里看不见，所以换成不断行空格，靠背景色变成"色块"；
 * 差异段里的换行额外补一个 ⏎，否则整行差异看不出来。
 */
function renderSegments(segments: DiffSegment[]) {
  return segments.map((seg, index) => {
    if (seg.kind === 'same') return <span key={index}>{seg.text}</span>
    const text = seg.text.replace(/ /g, '\u00A0').replace(/\n/g, '⏎\n')
    return (
      <span key={index} className={seg.kind === 'missing' ? 'wb-diff-miss' : 'wb-diff-extra'}>
        {text === '' ? '\u00A0' : text}
      </span>
    )
  })
}

export interface CaseTableProps {
  cases: CaseResult[]
}

export default function CaseTable({ cases }: CaseTableProps) {
  const [openIndex, setOpenIndex] = useState<number | null>(null)
  // diff: verdict 只给 ✓/✗ + 耗时：藏的是细节，不是结果（\u5951\u7ea6 §5）
  const detail = usePolicy().policy.diff === 'detail'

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
                  <pre>
                    {item.expect === 'no-crash'
                      ? '只要求不崩溃（不比对输出）'
                      : detail && item.diff !== undefined
                        ? renderSegments(item.diff.expected)
                        : item.expected || '（无）'}
                  </pre>
                </div>
                <div className="wb-case-line">
                  <span className="wb-case-label">实际</span>
                  <pre>{detail && item.diff !== undefined ? renderSegments(item.diff.actual) : item.actual || '（无输出）'}</pre>
                </div>
                {detail && item.diff !== undefined && (
                  <div className="wb-case-legend">
                    <span className="wb-diff-miss">绿色</span> 缺少的字符 · <span className="wb-diff-extra">红色</span> 多出的字符
                    <span className="wb-case-note">末尾空格与换行不影响判定</span>
                  </div>
                )}
                {item.exitLabel !== undefined && <div className="wb-case-exit">{item.exitLabel}</div>}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
