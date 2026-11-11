/**
 * 终端视图：输出流 + **内联光标**输入。
 *
 * 和 VS Code 一致的做法：输出只读可拖选，光标只在"正在输入的那行"；
 * 键盘由一个看不见的 textarea 接管（输入法、粘贴、组合键都交给它），
 * 我们只负责把字符和光标画在输出流的末尾。
 */
import { useEffect, useRef, useState } from 'react'
import type { ExitInfo } from '@hust-exam/shared'
import type { RunPhase, TerminalLine } from '../engine/useRun'

export interface TerminalViewProps {
  lines: TerminalLine[]
  phase: RunPhase
  exitInfo: ExitInfo | null
  onStdin: (text: string) => void
  onEof: () => void
  onStop: () => void
}

export default function TerminalView({ lines, phase, exitInfo, onStdin, onEof, onStop }: TerminalViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const captureRef = useRef<HTMLTextAreaElement | null>(null)
  const [draft, setDraft] = useState('')
  const [caret, setCaret] = useState(0)
  const [history, setHistory] = useState<string[]>([])
  const [historyIndex, setHistoryIndex] = useState(-1)
  /** 是否"贴着底部"：必须在内容增长**之前**记下来，否则永远算不平 */
  const stickRef = useRef(true)

  const running = phase === 'running'

  // 贴着底部时才自动跟随；用户往回翻就别抢他的滚动位置
  useEffect(() => {
    const host = scrollRef.current
    if (!host) return
    if (stickRef.current) host.scrollTop = host.scrollHeight
  }, [lines, draft])

  // 新一次运行：无论之前翻到哪儿，都拉回底部
  useEffect(() => {
    if (phase !== 'building') return
    stickRef.current = true
    const host = scrollRef.current
    if (host) host.scrollTop = host.scrollHeight
  }, [phase])

  // 程序结束：清掉没发出去的半行，避免残留
  useEffect(() => {
    if (running) return
    setDraft('')
    setCaret(0)
    setHistoryIndex(-1)
  }, [running])

  const focusInput = () => {
    if (running) captureRef.current?.focus()
  }

  const replaceDraft = (text: string) => {
    setDraft(text)
    setCaret(text.length)
    requestAnimationFrame(() => {
      captureRef.current?.setSelectionRange(text.length, text.length)
    })
  }

  const submit = () => {
    if (draft === '') return
    onStdin(draft)
    setHistory((prev) => [...prev, draft])
    setDraft('')
    setCaret(0)
    setHistoryIndex(-1)
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      submit()
      return
    }
    if (event.key === 'ArrowUp') {
      if (history.length === 0) return
      event.preventDefault()
      const next = historyIndex < 0 ? history.length - 1 : Math.max(0, historyIndex - 1)
      setHistoryIndex(next)
      replaceDraft(history[next] ?? '')
      return
    }
    if (event.key === 'ArrowDown') {
      if (historyIndex < 0) return
      event.preventDefault()
      const next = historyIndex + 1
      if (next >= history.length) {
        setHistoryIndex(-1)
        replaceDraft('')
      } else {
        setHistoryIndex(next)
        replaceDraft(history[next] ?? '')
      }
    }
  }

  return (
    <div className="wb-term">
      <div
        className="wb-term-scroll"
        ref={scrollRef}
        onClick={focusInput}
        onScroll={(event) => {
          const el = event.currentTarget
          stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
        }}
      >
        {lines.length === 0 && !running && (
          <div className="wb-term-empty">
            按 <kbd>Ctrl+Alt+N</kbd> 或点「运行测试（自定义）」开始；程序运行中直接在这里输入。
          </div>
        )}

        {lines.map((line) => (
          <span key={line.id} className={`wb-term-${line.kind}`}>
            {line.text}
          </span>
        ))}

        {running && (
          <span className="wb-term-typing">
            {draft.slice(0, caret)}
            <span className="wb-term-caret" />
            {draft.slice(caret)}
          </span>
        )}

        <textarea
          ref={captureRef}
          className="wb-term-capture"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value)
            setCaret(event.target.selectionStart ?? event.target.value.length)
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
          onKeyDown={onKeyDown}
          disabled={!running}
          rows={1}
          spellCheck={false}
          autoComplete="off"
          aria-label="终端输入"
        />
      </div>

      <div className="wb-term-bar">
        <span className="wb-term-hint">
          {running
            ? '直接敲键盘输入；Enter 发送，↑↓ 翻历史'
            : exitInfo !== null
              ? exitInfo.label
              : '程序未运行'}
        </span>
        <button type="button" className="wb-ghost" onClick={onEof} disabled={!running} title="关闭 stdin，让程序读到文件结束">
          发送 EOF
        </button>
        <button type="button" className="wb-ghost wb-danger" onClick={onStop} disabled={phase === 'idle'}>
          停止
        </button>
      </div>
    </div>
  )
}
