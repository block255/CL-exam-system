/** 底部面板：测试用例 / 终端 / 编译问题 */
import { useMemo } from 'react'
import type { BuildDiagnostic, ExitInfo } from '@hust-exam/shared'
import type { CaseResult, PanelTab, RunPhase, TerminalLine } from '../engine/useRun'
import CaseTable from './CaseTable'
import TerminalView from './TerminalView'
import { usePolicy } from '../policy/policy'

export interface BottomPanelProps {
  tab: PanelTab
  onTab: (tab: PanelTab) => void
  phase: RunPhase
  lines: TerminalLine[]
  cases: CaseResult[]
  diagnostics: BuildDiagnostic[]
  exitInfo: ExitInfo | null
  height: number
  collapsed: boolean
  onToggleCollapse: () => void
  onResizeStart: (event: React.PointerEvent<HTMLDivElement>) => void
  onResizeMove: (event: React.PointerEvent<HTMLDivElement>) => void
  onResizeEnd: (event: React.PointerEvent<HTMLDivElement>) => void
  onStdin: (text: string) => void
  onEof: () => void
  onStop: () => void
  onClear: () => void
  onJump: (diagnostic: BuildDiagnostic) => void
  /** 调试会话开着：「调试」页签才出现（它和运行测试互斥） */
  debugging: boolean
  /** 调试面板（由父组件渲染好塞进来，保持布局在面板内） */
  debugPanel: React.ReactNode
}

export default function BottomPanel({
  tab,
  onTab,
  phase,
  lines,
  cases,
  diagnostics,
  exitInfo,
  height,
  collapsed,
  onToggleCollapse,
  onResizeStart,
  onResizeMove,
  onResizeEnd,
  onStdin,
  onEof,
  onStop,
  onClear,
  onJump,
  debugging,
  debugPanel,
}: BottomPanelProps) {
  const problemCount = diagnostics.filter((d) => d.severity !== 'note').length
  const passed = useMemo(() => cases.filter((c) => c.status === 'pass').length, [cases])
  // 「调试」页签一直显示：调试输入要在开始之前填，页签不能等会话开了才出现
  // `diagnostics: none` 时整个「编译问题」页签消失（三处必须同时生效，这是第三处）
  const { policy } = usePolicy()
  const showProblems = policy.diagnostics === 'all'
  const activeTab: PanelTab = tab === 'problems' && !showProblems ? 'terminal' : tab

  return (
    <section className="wb-panel" style={collapsed ? { height: 34 } : { height }}>
      {!collapsed && (
        <div
          className="wb-panel-resizer"
          onPointerDown={onResizeStart}
          onPointerMove={onResizeMove}
          onPointerUp={onResizeEnd}
        />
      )}

      <div className="wb-panel-tabs">
        <button
          type="button"
          className={`wb-panel-tab${activeTab === 'debug' ? ' is-active' : ''}`}
          onClick={() => onTab('debug')}
          title="断点、变量、调用栈；调试输入也在这里填"
        >
          调试
        </button>
        <button
          type="button"
          className={`wb-panel-tab${activeTab === 'cases' ? ' is-active' : ''}`}
          onClick={() => onTab('cases')}
        >
          测试用例
          {cases.length > 0 && (
            <span className="wb-panel-badge">
              {passed}/{cases.length}
            </span>
          )}
        </button>
        <button
          type="button"
          className={`wb-panel-tab${activeTab === 'terminal' ? ' is-active' : ''}`}
          onClick={() => onTab('terminal')}
        >
          终端
        </button>
        {showProblems && (
          <button
            type="button"
            className={`wb-panel-tab${activeTab === 'problems' ? ' is-active' : ''}`}
            onClick={() => onTab('problems')}
          >
            编译问题
            {problemCount > 0 && <span className="wb-panel-badge is-warn">{problemCount}</span>}
          </button>
        )}

        <div className="wb-panel-actions">
          {activeTab === 'terminal' && (
            <button type="button" className="wb-ghost" onClick={onClear} title="清空终端输出">
              清屏
            </button>
          )}
          <button type="button" className="wb-ghost" onClick={onToggleCollapse}>
            {collapsed ? '⌃ 展开' : '⌄ 收起'}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="wb-panel-body">
          {activeTab === 'debug' && debugPanel}
          {activeTab === 'cases' && <CaseTable cases={cases} />}
          {activeTab === 'terminal' && (
            <TerminalView
              lines={lines}
              phase={phase}
              exitInfo={exitInfo}
              onStdin={onStdin}
              onEof={onEof}
              onStop={onStop}
            />
          )}
          {activeTab === 'problems' &&
            (diagnostics.length === 0 ? (
              <div className="wb-term-empty">没有编译问题。</div>
            ) : (
              <div className="wb-problems">
                {diagnostics.map((item, index) => (
                  <button
                    key={`${item.file}-${item.line}-${item.column}-${index}`}
                    type="button"
                    className={`wb-problem is-${item.severity}`}
                    onClick={() => onJump(item)}
                    title="跳到出错位置"
                  >
                    <span className="wb-problem-where">
                      {item.file === '' ? '' : `${item.file}:${item.line}:${item.column}`}
                    </span>
                    <span className="wb-problem-msg">{item.message}</span>
                    <span className="wb-problem-sev">{item.severity}</span>
                  </button>
                ))}
              </div>
            ))}
        </div>
      )}
    </section>
  )
}
