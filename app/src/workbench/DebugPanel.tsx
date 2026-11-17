/**
 * 调试面板：断点 | 变量 | 调用栈 —— 三栏并排。
 *
 * 放在底部面板里（和「终端」「编译问题」同一排页签），因为调试和运行测试互斥，
 * 同一块位置两套内容正好。
 * 变量只显示 `name = value`：gdb 的 DAP 不给 `type`，硬要显示会出现"C 有类型、Python 没有"的割裂。
 */
import type { DebugFrame, DebugScope, DebugVariable } from '@hust-exam/shared'

export interface DebugPanelProps {
  /** 会话开着（含正在跑、已暂停） */
  debugging: boolean
  /** 停在某处：变量与栈有内容 */
  paused: boolean
  breakpoints: Record<string, number[]>
  frames: DebugFrame[]
  selectedFrameId: number | null
  scopes: DebugScope[]
  variables: Record<number, DebugVariable[]>
  stdin: string
  onStdin: (text: string) => void
  onSelectFrame: (frameId: number) => void
  onExpand: (variablesReference: number) => void
  onRemoveBreakpoint: (path: string, line: number) => void
  onGoto: (path: string, line: number) => void
}

export default function DebugPanel({
  debugging,
  paused,
  breakpoints,
  frames,
  selectedFrameId,
  scopes,
  variables,
  stdin,
  onStdin,
  onSelectFrame,
  onExpand,
  onRemoveBreakpoint,
  onGoto,
}: DebugPanelProps) {
  const breakpointRows: Array<{ path: string; line: number }> = []
  for (const path of Object.keys(breakpoints).sort()) {
    for (const line of breakpoints[path] ?? []) breakpointRows.push({ path, line })
  }

  return (
    <div className="wb-dbg">
      <div className="wb-dbg-stdin">
        <label className="wb-dbg-stdin-label" htmlFor="wb-dbg-stdin">
          调试输入
        </label>
        <textarea
          id="wb-dbg-stdin"
          className="wb-dbg-stdin-box"
          value={stdin}
          rows={2}
          spellCheck={false}
          disabled={debugging}
          placeholder="开始调试前填（多行）；留空则程序读到 EOF"
          onChange={(event) => onStdin(event.target.value)}
        />
        <span className="wb-dbg-stdin-hint">{debugging ? '本次调试的输入已定，要换就停止后重开' : '启动前给一次'}</span>
      </div>

      <div className="wb-dbg-cols">
        <section className="wb-dbg-col">
          <header className="wb-dbg-head">断点 {breakpointRows.length > 0 && <span className="wb-dbg-count">{breakpointRows.length}</span>}</header>
          <div className="wb-dbg-body">
            {breakpointRows.length === 0 ? (
              <div className="wb-dbg-empty">点编辑器左侧灰槽上那一小块可下断点</div>
            ) : (
              <ul className="wb-dbg-list">
                {breakpointRows.map((item) => (
                  <li key={`${item.path}:${item.line}`} className="wb-dbg-bp">
                    <button type="button" className="wb-dbg-link" onClick={() => onGoto(item.path, item.line)} title="跳到这一行">
                      {item.path}:{item.line}
                    </button>
                    <button
                      type="button"
                      className="wb-dbg-x"
                      onClick={() => onRemoveBreakpoint(item.path, item.line)}
                      title="删除这个断点"
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section className="wb-dbg-col">
          <header className="wb-dbg-head">变量</header>
          <div className="wb-dbg-body">
            {!paused ? (
              <div className="wb-dbg-empty">{debugging ? '程序在跑，停下来才有变量' : '还没有调试会话'}</div>
            ) : scopes.length === 0 ? (
              <div className="wb-dbg-empty">这一帧没有可显示的变量</div>
            ) : (
              scopes.map((scope) => (
                <div key={`${scope.name}-${scope.variablesReference}`} className="wb-dbg-scope">
                  <div className="wb-dbg-scope-name">{scope.name}</div>
                  <VarList
                    list={variables[scope.variablesReference] ?? []}
                    variables={variables}
                    onExpand={onExpand}
                  />
                </div>
              ))
            )}
          </div>
        </section>

        <section className="wb-dbg-col">
          <header className="wb-dbg-head">调用栈</header>
          <div className="wb-dbg-body">
            {!paused ? (
              <div className="wb-dbg-empty">{debugging ? '程序在跑，停下来才有调用栈' : '还没有调试会话'}</div>
            ) : frames.length === 0 ? (
              <div className="wb-dbg-empty">没有学生代码的帧</div>
            ) : (
              <ul className="wb-dbg-list">
                {frames.map((frame, index) => (
                  <li key={frame.id}>
                    <button
                      type="button"
                      className={`wb-dbg-frame${frame.id === selectedFrameId ? ' is-active' : ''}`}
                      onClick={() => onSelectFrame(frame.id)}
                      title="选中这一帧看它的变量"
                    >
                      <span className="wb-dbg-frame-no">#{index}</span>
                      <span className="wb-dbg-frame-name">{frame.name}</span>
                      <span className="wb-dbg-frame-where">
                        {frame.source ?? '?'}:{frame.line}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}

function VarList({
  list,
  variables,
  onExpand,
}: {
  list: DebugVariable[]
  variables: Record<number, DebugVariable[]>
  onExpand: (variablesReference: number) => void
}) {
  if (list.length === 0) return <div className="wb-dbg-empty">（空）</div>

  return (
    <ul className="wb-dbg-vars">
      {list.map((item) => {
        const children = item.variablesReference > 0 ? variables[item.variablesReference] : undefined
        const head = (
          <>
            <span className="wb-dbg-name">{item.name}</span>
            <span className="wb-dbg-eq"> = </span>
            <span className="wb-dbg-val">{item.value === '' ? '—' : item.value}</span>
          </>
        )

        if (item.variablesReference === 0) {
          return (
            <li key={item.name} className="wb-dbg-var">
              {head}
            </li>
          )
        }

        return (
          <li key={item.name} className="wb-dbg-var">
            <details
              onToggle={(event) => {
                if (event.currentTarget.open && children === undefined) onExpand(item.variablesReference)
              }}
            >
              <summary>{head}</summary>
              {children === undefined ? (
                <div className="wb-dbg-empty">读取中…</div>
              ) : (
                <VarList list={children} variables={variables} onExpand={onExpand} />
              )}
            </details>
          </li>
        )
      })}
    </ul>
  )
}
