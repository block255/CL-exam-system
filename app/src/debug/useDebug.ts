/**
 * 调试状态机：断点表、栈、变量、当前位置，以及和引擎的来回。
 *
 * 三条规矩（都和"调试器比运行测试娇气"有关）：
 *  1. `debug.start` 返回之前，事件可能已经到了（configurationDone 一完成程序就停下），
 *     所以先到的进缓冲，拿到 sessionId 再回放。
 *  2. 事件都带 sessionId：引擎可能同时开着别的会话（另一道题），不能串。
 *  3. 程序输出走终端，不在这里攒——终端只有一个数据源。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Rpc,
  type BuildDiagnostic,
  type DebugBreakpoint,
  type DebugEvent,
  type DebugFrame,
  type DebugScope,
  type DebugStartResult,
  type DebugVariable,
} from '@hust-exam/shared'
import { engine } from '../engine/client'

export type DebugPhase = 'idle' | 'starting' | 'running' | 'stopped'

export interface DebugStartRequest {
  examId: string
  questionId: string
  language: string
  entryFile?: string
  files: Array<{ path: string; content: string }>
  compileArgs?: string[]
}

export interface DebugHooks {
  /** 被调试程序的输出 → 终端 */
  onOutput: (kind: 'out' | 'err', text: string) => void
  /** 启动失败（编译不过等）：让外面切到「编译问题」页签并显示这些诊断 */
  onStartFailed: (message: string, diagnostics: BuildDiagnostic[]) => void
  /** 停在断点/单步完成：外面据此切到「调试」页签 */
  onPause: () => void
}

interface BufferedEvent {
  sessionId: string
  event: DebugEvent
}

export function useDebug(hooks: DebugHooks) {
  const [phase, setPhase] = useState<DebugPhase>('idle')
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [threadId, setThreadId] = useState(1)
  const [current, setCurrent] = useState<{ path: string; line: number } | null>(null)
  const [frames, setFrames] = useState<DebugFrame[]>([])
  const [scopes, setScopes] = useState<DebugScope[]>([])
  const [selectedFrameId, setSelectedFrameId] = useState<number | null>(null)
  const [variables, setVariables] = useState<Record<number, DebugVariable[]>>({})
  const [breakpoints, setBreakpoints] = useState<Record<string, number[]>>({})
  const [message, setMessage] = useState<string | null>(null)
  const [stdin, setStdin] = useState('')

  const sessionRef = useRef<string | null>(null)
  /** 启动代号：每次「停止」都 +1，用于作废还在飞的启动（见 `start`） */
  const startEpochRef = useRef(0)
  const breakpointsRef = useRef<Record<string, number[]>>({})
  const stdinRef = useRef('')
  const bufferRef = useRef<BufferedEvent[]>([])
  const hooksRef = useRef(hooks)
  hooksRef.current = hooks
  stdinRef.current = stdin

  const clearFrames = useCallback(() => {
    setFrames([])
    setScopes([])
    setVariables({})
    setSelectedFrameId(null)
    setCurrent(null)
  }, [])

  /** 拉某一帧的变量：先 scopes，再每个 scope 的 variables */
  const loadFrame = useCallback(async (sid: string, frameId: number) => {
    const raw = await engine.call<DebugScope[]>(Rpc.debugScopes, { sessionId: sid, frameId })
    // gdb 还会给 Registers（上百个），界面上一堆 rax/rbx 只是噪音
    const nextScopes = raw.filter((scope) => scope.name !== 'Registers')
    setScopes(nextScopes)
    const table: Record<number, DebugVariable[]> = {}
    for (const scope of nextScopes) {
      if (scope.variablesReference === 0) continue
      table[scope.variablesReference] = await engine.call<DebugVariable[]>(Rpc.debugVariables, {
        sessionId: sid,
        variablesReference: scope.variablesReference,
      })
    }
    setVariables(table)
  }, [])

  const handleEvent = useCallback(
    (sid: string, event: DebugEvent) => {
      switch (event.type) {
        case 'starting':
          setPhase('starting')
          return

        case 'stopped': {
          setPhase('stopped')
          setThreadId(event.threadId)
          setCurrent(event.path !== undefined ? { path: event.path, line: event.line ?? 0 } : null)
          hooksRef.current.onPause()
          // 先把栈拉下来；变量等选中帧再拉
          void engine
            .call<DebugFrame[]>(Rpc.debugStackTrace, { sessionId: sid, threadId: event.threadId })
            .then((list) => {
              setFrames(list)
              const top = list[0]
              if (top === undefined) {
                setScopes([])
                setVariables({})
                setSelectedFrameId(null)
                return
              }
              setSelectedFrameId(top.id)
              return loadFrame(sid, top.id)
            })
            .catch((err: Error) => setMessage(err.message))
          return
        }

        case 'continued':
          setPhase('running')
          setThreadId(event.threadId)
          setCurrent(null)
          return

        case 'output':
          // `console` 是调试器自己说的话（gdb 的版本横幅、"Breakpoint 2 at 0x…"、线程退出），
          // 混进「终端」会让学生以为是自己程序打印的。终端只留程序真正的 stdout/stderr。
          if (event.text !== '' && event.category !== 'console') {
            hooksRef.current.onOutput(event.category === 'stderr' ? 'err' : 'out', event.text)
          }
          return

        case 'exited':
          // inferior 退出：会话可能还在（适配器等 disconnect），但已经没有可看的东西了
          setPhase('idle')
          setCurrent(null)
          return

        case 'terminated':
          sessionRef.current = null
          setSessionId(null)
          setPhase('idle')
          clearFrames()
          return

        case 'failed':
          setPhase('idle')
          setMessage(event.message)
          return

        default:
          return
      }
    },
    [clearFrames, loadFrame],
  )

  // 事件订阅只注册一次；用 ref 读当前会话
  useEffect(() => {
    return engine.onDebugEvent((sid, event) => {
      if (sessionRef.current === null) {
        bufferRef.current.push({ sessionId: sid, event })
        return
      }
      if (sessionRef.current !== sid) return
      handleEvent(sid, event)
    })
  }, [handleEvent])

  const start = useCallback(
    async (req: DebugStartRequest): Promise<boolean> => {
      setPhase('starting')
      setMessage(null)
      clearFrames()
      bufferRef.current = []
      /**
       * 这次启动的代号。启动要几秒（编译 + gdb 握手），期间学生完全可能按「停止」——
       * 那时 `sessionRef` 还是 null，一个 RPC 都发不出去。于是回来时靠这个代号判断
       * "我已经被作废了"，把刚拿到的会话**立刻收掉**，而不是把界面改回运行中。
       */
      const epoch = startEpochRef.current

      const list: DebugBreakpoint[] = []
      for (const [path, lines] of Object.entries(breakpointsRef.current)) {
        for (const line of lines) list.push({ path, line })
      }

      try {
        const result = await engine.call<DebugStartResult>(Rpc.debugStart, {
          ...req,
          stdin: stdinRef.current,
          breakpoints: list,
        })

        if (epoch !== startEpochRef.current) {
          // 启动期间被停止过：这个会话没人要了，收掉它，界面保持"没有会话"
          if (result.started && result.sessionId !== undefined) {
            void engine.call(Rpc.debugStop, { sessionId: result.sessionId }).catch(() => undefined)
          }
          return false
        }

        if (!result.started) {
          setPhase('idle')
          setMessage(result.message)
          hooksRef.current.onStartFailed(result.message, result.diagnostics)
          return false
        }

        sessionRef.current = result.sessionId
        setSessionId(result.sessionId)
        setPhase('running')

        // 回放"抢跑"的事件
        const early = bufferRef.current.filter((item) => item.sessionId === result.sessionId)
        bufferRef.current = []
        for (const item of early) handleEvent(item.sessionId, item.event)
        return true
      } catch (err) {
        setPhase('idle')
        setMessage((err as Error).message)
        return false
      }
    },
    [clearFrames, handleEvent],
  )

  const stop = useCallback(async () => {
    // 先作废在飞的启动：否则它回来会把 phase 又设回 running（"停止后自己又跑起来"）
    startEpochRef.current += 1
    const sid = sessionRef.current
    sessionRef.current = null
    setSessionId(null)
    setPhase('idle')
    clearFrames()
    if (sid === null) return
    try {
      await engine.call(Rpc.debugStop, { sessionId: sid })
    } catch {
      /* 会话可能已经自己结束了 */
    }
  }, [clearFrames])

  const control = useCallback(
    async (method: string) => {
      const sid = sessionRef.current
      if (sid === null) return
      try {
        await engine.call(method, { sessionId: sid, threadId })
      } catch (err) {
        setMessage((err as Error).message)
      }
    },
    [threadId],
  )

  const toggleBreakpoint = useCallback(
    (path: string, line: number) => {
      const next: Record<string, number[]> = { ...breakpointsRef.current }
      const lines = new Set(next[path] ?? [])
      if (lines.has(line)) lines.delete(line)
      else lines.add(line)
      next[path] = [...lines].sort((a, b) => a - b)
      breakpointsRef.current = next
      setBreakpoints(next)

      const sid = sessionRef.current
      if (sid !== null) {
        void engine
          .call(Rpc.debugBreakpoints, { sessionId: sid, path, lines: next[path] })
          .catch((err: Error) => setMessage(err.message))
      }
    },
    [],
  )

  const removeBreakpoint = useCallback(
    (path: string, line: number) => {
      if ((breakpointsRef.current[path] ?? []).includes(line)) toggleBreakpoint(path, line)
    },
    [toggleBreakpoint],
  )

  const selectFrame = useCallback(
    (frameId: number) => {
      const sid = sessionRef.current
      if (sid === null) return
      setSelectedFrameId(frameId)
      void loadFrame(sid, frameId).catch((err: Error) => setMessage(err.message))
    },
    [loadFrame],
  )

  /** 展开结构体/数组的一层子项 */
  const expandVariable = useCallback(async (variablesReference: number) => {
    const sid = sessionRef.current
    if (sid === null || variablesReference === 0) return
    try {
      const list = await engine.call<DebugVariable[]>(Rpc.debugVariables, { sessionId: sid, variablesReference })
      setVariables((prev) => ({ ...prev, [variablesReference]: list }))
    } catch (err) {
      setMessage((err as Error).message)
    }
  }, [])

  return {
    phase,
    sessionId,
    threadId,
    current,
    frames,
    scopes,
    selectedFrameId,
    variables,
    breakpoints,
    message,
    stdin,
    setStdin,
    start,
    stop,
    continueRun: () => control(Rpc.debugContinue),
    stepOver: () => control(Rpc.debugNext),
    stepInto: () => control(Rpc.debugStepIn),
    stepOut: () => control(Rpc.debugStepOut),
    pause: () => control(Rpc.debugPause),
    toggleBreakpoint,
    removeBreakpoint,
    selectFrame,
    expandVariable,
    /** 会话开着（含正在跑/已暂停） */
    active: phase !== 'idle',
  }
}

export type DebugApi = ReturnType<typeof useDebug>
