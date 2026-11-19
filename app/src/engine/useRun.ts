/**
 * 运行测试的状态机。
 *
 * 只管一个前端进程：同一时刻只有一个运行，切换/重复点击都会被拦住（引擎侧也有守卫）。
 * 预设与自定义走同一条通道，区别只在 stdin 怎么给、输出往哪显示。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Rpc,
  describeExit,
  type BuildDiagnostic,
  type ExitInfo,
  type PresetCase,
  type RunEvent,
  type RunStartResult,
  type StopReason,
} from '@hust-exam/shared'
import { engine } from './client'
import { buildFailLine, type DiagnosticsMode } from './build-line'
import { compareStdout, type DiffSegment } from './compare'

export type TerminalKind = 'cmd' | 'out' | 'err' | 'info' | 'stdin'

export interface TerminalLine {
  id: number
  kind: TerminalKind
  text: string
}

export type CaseStatus = 'pending' | 'running' | 'pass' | 'diff' | 'timeout' | 'crash' | 'build-failed'

export interface CaseResult {
  name: string
  stdin: string
  expected: string
  status: CaseStatus
  actual: string
  /** 差异分段：期望侧标绿、实际侧标红；通过或没跑时不填 */
  diff?: { expected: DiffSegment[]; actual: DiffSegment[] }
  exitLabel?: string
  durationMs?: number
}

export type RunPhase = 'idle' | 'building' | 'running'

export type PanelTab = 'cases' | 'terminal' | 'problems' | 'debug'

export interface RunRequest {
  examId: string
  questionId: string
  language: string
  entryFile?: string
  files: Array<{ path: string; content: string }>
  compileArgs?: string[]
  /** 题目给的时限（毫秒），只有预设运行用它；不给则走引擎默认 */
  timeLimitMs?: number
  /** 策略只允许编译（policy.run: false）：编译通过就收尾，不运行 */
  compileOnly?: boolean
}

/** 自定义运行不限时：学生要边看提示边敲，任何"总时长"都会惩罚认真思考 */
const CUSTOM_TIMEOUT_MS = 0

interface Outcome {
  buildOk: boolean
  stdout: string
  stderr: string
  exitCode: number | null
  stopReason: StopReason
  durationMs: number
}

/** 终端最多留这么多块，超出丢最早的（引擎那边还另有 2 MB 上限） */
const MAX_LINES = 1500

const EMPTY_OUTCOME: Outcome = {
  buildOk: false,
  stdout: '',
  stderr: '',
  exitCode: null,
  stopReason: 'exit',
  durationMs: 0,
}

function judgeCase(expected: string, outcome: Outcome): Omit<CaseResult, 'name' | 'stdin' | 'expected'> {
  const exit = describeExit(outcome.exitCode, outcome.stopReason)
  const base = { actual: outcome.stdout, exitLabel: exit.label, durationMs: outcome.durationMs }

  if (exit.kind === 'timeout') return { ...base, status: 'timeout' }
  if (exit.kind === 'crash' || exit.kind === 'nonzero') return { ...base, status: 'crash' }

  const diff = compareStdout(expected, outcome.stdout)
  return diff.same ? { ...base, status: 'pass' } : { ...base, status: 'diff', diff }
}

export interface RunOptions {
  /** 「编译细节」两档：`none` 时失败那行不给条数（规格 6.2） */
  diagnostics: DiagnosticsMode
}

export function useRun(options: RunOptions = { diagnostics: 'all' }) {
  // 策略可能中途被 debug 面板改掉，所以用 ref 读最新值（事件回调是长活的）
  const diagMode = useRef<DiagnosticsMode>(options.diagnostics)
  diagMode.current = options.diagnostics

  const [phase, setPhase] = useState<RunPhase>('idle')
  const [lines, setLines] = useState<TerminalLine[]>([])
  const [cases, setCases] = useState<CaseResult[]>([])
  const [diagnostics, setDiagnostics] = useState<BuildDiagnostic[]>([])
  const [exitInfo, setExitInfo] = useState<ExitInfo | null>(null)
  const [tab, setTab] = useState<PanelTab>('terminal')
  const [connected, setConnected] = useState(false)

  const lineId = useRef(0)
  const activeRun = useRef<string | null>(null)
  const starting = useRef(false)
  const buffered = useRef<Array<{ runId: string; event: RunEvent }>>([])
  const silentOutput = useRef(false)
  const outRef = useRef('')
  const errRef = useRef('')
  const resolveOutcome = useRef<((outcome: Outcome) => void) | null>(null)

  const append = useCallback((kind: TerminalKind, text: string) => {
    if (text === '') return
    const id = ++lineId.current
    setLines((prev) => {
      const trimmed = prev.length >= MAX_LINES ? prev.slice(prev.length - MAX_LINES + 1) : prev
      return [...trimmed, { id, kind, text }]
    })
  }, [])

  const finish = useCallback((outcome: Outcome) => {
    activeRun.current = null
    const resolve = resolveOutcome.current
    resolveOutcome.current = null
    resolve?.(outcome)
  }, [])

  const handleEvent = useCallback(
    (event: RunEvent) => {
      switch (event.type) {
        case 'build-started':
          setPhase('building')
          return

        case 'build-finished': {
          setDiagnostics(event.diagnostics)
          if (event.compileLine !== undefined) append('cmd', `$ ${event.compileLine}\n`)
          if (event.ok) {
            append('info', `✓ 编译通过 · ${(event.durationMs / 1000).toFixed(2)} s\n`)
            if (event.execLine !== undefined && !silentOutput.current) append('cmd', `$ ${event.execLine}\n`)
          } else {
            append('err', buildFailLine(diagMode.current, event.diagnostics.length))
            setPhase('idle')
            finish({ ...EMPTY_OUTCOME, buildOk: false, durationMs: event.durationMs })
            return
          }
          setPhase('running')
          return
        }

        case 'stdout':
          outRef.current += event.data
          if (!silentOutput.current) append('out', event.data)
          return

        case 'stderr':
          errRef.current += event.data
          if (!silentOutput.current) append('err', event.data)
          return

        case 'exited': {
          const info = describeExit(event.exitCode, event.stopReason)
          setPhase('idle')
          if (!silentOutput.current) {
            append('info', `\n── ${info.label} · ${(event.durationMs / 1000).toFixed(2)} s ──\n`)
            setExitInfo(info)
          }
          finish({
            buildOk: true,
            stdout: outRef.current,
            stderr: errRef.current,
            exitCode: event.exitCode,
            stopReason: event.stopReason,
            durationMs: event.durationMs,
          })
          return
        }

        case 'failed':
          setPhase('idle')
          append('err', `\n✗ ${event.message}\n`)
          finish(EMPTY_OUTCOME)
          return
      }
    },
    [append, finish],
  )

  // 事件跑在 React 之外，用 ref 判断归属；runId 还没回来时先进缓冲，避免漏掉头几条
  useEffect(() => {
    const offRun = engine.onRunEvent((runId, event) => {
      if (runId === activeRun.current) {
        handleEvent(event)
        return
      }
      if (starting.current) buffered.current.push({ runId, event })
    })
    const offState = engine.onState((state) => setConnected(state === 'open'))
    return () => {
      offRun()
      offState()
    }
  }, [handleEvent])

  const startOne = useCallback(
    async (req: RunRequest, opts: { silent: boolean; stdin?: string; reuseBuild?: boolean; timeoutMs?: number }): Promise<Outcome> => {
      outRef.current = ''
      errRef.current = ''
      silentOutput.current = opts.silent
      buffered.current = []
      starting.current = true
      setPhase('building')

      const outcome = new Promise<Outcome>((resolve) => {
        resolveOutcome.current = resolve
      })

      try {
        const result = await engine.call<RunStartResult>(Rpc.runStart, {
          examId: req.examId,
          questionId: req.questionId,
          language: req.language,
          entryFile: req.entryFile,
          files: req.files,
          compileArgs: req.compileArgs,
          timeoutMs: opts.timeoutMs,
          stdin: opts.stdin,
          reuseBuild: opts.reuseBuild,
          compileOnly: req.compileOnly,
        })

        activeRun.current = result.runId
        const early = buffered.current.filter((item) => item.runId === result.runId)
        buffered.current = []
        starting.current = false
        for (const item of early) handleEvent(item.event)

        return await outcome
      } catch (err) {
        starting.current = false
        setPhase('idle')
        append('err', `✗ ${(err as Error).message}\n`)
        return EMPTY_OUTCOME
      }
    },
    [append, handleEvent],
  )

  const startCustom = useCallback(
    async (req: RunRequest) => {
      setTab('terminal')
      setExitInfo(null)
      append('info', '\n── 运行测试（自定义）──\n')
      return startOne(req, { silent: false, timeoutMs: CUSTOM_TIMEOUT_MS })
    },
    [append, startOne],
  )

  const startPresets = useCallback(
    async (req: RunRequest, presets: PresetCase[]) => {
      if (presets.length === 0) return
      setTab('cases')
      setCases(
        presets.map((preset) => ({
          name: preset.name,
          stdin: preset.stdin,
          expected: preset.expectedStdout,
          status: 'pending' as CaseStatus,
          actual: '',
        })),
      )
      append('info', `\n── 运行测试（预设）· ${presets.length} 组 ──\n`)

      for (let i = 0; i < presets.length; i++) {
        const preset = presets[i]
        if (preset === undefined) continue
        setCases((prev) => prev.map((item, idx) => (idx === i ? { ...item, status: 'running' } : item)))

        const outcome = await startOne(req, {
          silent: true,
          stdin: preset.stdin,
          reuseBuild: i > 0,
          timeoutMs: req.timeLimitMs,
        })

        if (!outcome.buildOk) {
          setCases((prev) => prev.map((item) => ({ ...item, status: 'build-failed' })))
          return
        }

        const verdict = judgeCase(preset.expectedStdout, outcome)
        setCases((prev) => prev.map((item, idx) => (idx === i ? { ...item, ...verdict } : item)))
      }
    },
    [append, startOne],
  )

  const stop = useCallback(() => {
    const runId = activeRun.current
    if (runId === null) return
    void engine.call(Rpc.runKill, { runId })
  }, [])

  const sendStdin = useCallback(
    (text: string) => {
      const runId = activeRun.current
      if (runId === null) return
      // 字符已经在终端里显示过了（内联输入），这里只把这一行落到输出流里
      append('stdin', `${text}\n`)
      void engine.call(Rpc.runStdin, { runId, text: `${text}\n` })
    },
    [append],
  )

  const sendEof = useCallback(() => {
    const runId = activeRun.current
    if (runId === null) return
    append('info', '\n[已发送 EOF]\n')
    void engine.call(Rpc.runEof, { runId })
  }, [append])

  const reset = useCallback(() => {
    setLines([])
    setCases([])
    setDiagnostics([])
    setExitInfo(null)
  }, [])

  return {
    phase,
    lines,
    cases,
    diagnostics,
    exitInfo,
    tab,
    setTab,
    connected,
    startCustom,
    startPresets,
    stop,
    sendStdin,
    sendEof,
    reset,
    clearTerminal: () => setLines([]),
    /** 调试输出也进同一个终端（终端只有一个数据源） */
    appendLog: append,
    /** 调试启动时的编译失败：把诊断塞进「编译问题」页签 */
    showDiagnostics: (list: BuildDiagnostic[]) => setDiagnostics(list),
  }
}
