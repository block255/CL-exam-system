/**
 * 屏 B · 监考（`running`）与收卷（`ended`）。
 *
 * 数据面是**轮询**：每秒一次 `poll()`，服务端不推（`服务端/架构.md` §8.2）。
 * 心跳列的"几秒前"由本机时钟算——服务端只给 `lastSeenAt`，
 * 所以页面每秒重渲染一次，数字自己走。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AdminState, AdminStudentRow, StudentPhase } from '@hust-exam/shared'
import type { ActionResult, Bridge, Snapshot } from './bridge'
import { clockOf, formatRemaining, secondClockOf, secondsAgo, secondsLeft, toLocalInput } from './format'

const PHASE_TEXT: Record<StudentPhase, string> = {
  absent: '未登录',
  'not-started': '未开考',
  'in-exam': '考试中',
  submitting: '交卷中',
  submitted: '已交卷',
}

type Filter = 'all' | StudentPhase | 'offline'

/**
 * 进过答题页、心跳超过 30 秒没来 = **离线**。
 *
 * 关机、拔网线、蓝屏、客户端被杀，在服务端眼里都是"心跳停了"——分不出来，也不需要分；
 * 老师看到「离线」就该过去看一眼那台机器。阈值与服务端的在线窗口同一个（`presence.ts`）。
 */
const isOffline = (row: AdminStudentRow): boolean => row.phase === 'in-exam' && !row.online

const phaseText = (row: AdminStudentRow): string => (isOffline(row) ? '离线' : PHASE_TEXT[row.phase])

export interface MonitorProps {
  snap: Snapshot
  busy: boolean
  api: Bridge
  act: <T>(run: () => Promise<ActionResult<T>>) => Promise<T | null>
  ask: (text: string, ok: () => void) => void
  refresh: () => Promise<void>
}

export default function MonitorPage(props: MonitorProps): React.ReactElement {
  const { snap, busy, api, act, ask, refresh } = props
  const [state, setState] = useState<AdminState | null>(null)
  const [rows, setRows] = useState<AdminStudentRow[]>([])
  const [filter, setFilter] = useState<Filter>('all')
  const [notice, setNotice] = useState('')
  const [result, setResult] = useState<string | null>(null)
  /** 每秒走一次的节拍：心跳秒数与剩余时间都要它 */
  const [, setBeat] = useState(0)
  /** 「改结束时刻」（`running` 时开考时刻已锁，只能改结束）*/
  const [endAtInput, setEndAtInput] = useState('')
  const appliedEnd = useRef<string | null>(null)

  // **状态优先取每秒轮询的 `/admin/state`**：壳快照只在动作后刷新一次，
  // 拿它当权威就会出现"服务端已结束、页面还显示已开考、剩余 0:00"这种混合态。
  const status = state?.run.status ?? snap.run?.status ?? 'running'
  const online = snap.server.up
  const runEndAt = state?.run.endAt ?? snap.run?.endAt ?? ''
  const runStartAt = snap.run?.startAt ?? state?.run.startAt ?? ''

  // 结束时刻的输入框：**每份 run 只套一次**，否则老师每敲一个字就被轮询顶回去
  useEffect(() => {
    if (runEndAt === '' || appliedEnd.current === runEndAt) return
    appliedEnd.current = runEndAt
    setEndAtInput(toLocalInput(runEndAt))
  }, [runEndAt])

  const endMs = endAtInput === '' ? Number.NaN : Date.parse(endAtInput)
  const startMs = Date.parse(runStartAt)
  const endAtValid = Number.isFinite(endMs) && Number.isFinite(startMs) && endMs > startMs

  const tick = useCallback(async () => {
    const polled = await api.poll()
    setState((polled.state as AdminState | null) ?? null)
    setRows((polled.students as AdminStudentRow[]) ?? [])
  }, [api])

  useEffect(() => {
    let stopped = false
    const run = async (): Promise<void> => {
      if (stopped) return
      await tick()
    }
    void run()
    const poll = window.setInterval(() => void run(), 1000)
    const beat = window.setInterval(() => setBeat((n) => n + 1), 1000)
    return () => {
      stopped = true
      window.clearInterval(poll)
      window.clearInterval(beat)
    }
  }, [tick])

  const counts = useMemo(() => {
    const out: Record<Filter, number> = {
      all: rows.length,
      absent: 0,
      'not-started': 0,
      'in-exam': 0,
      submitting: 0,
      submitted: 0,
      offline: 0,
    }
    for (const row of rows) {
      if (isOffline(row)) out.offline += 1
      else out[row.phase] += 1
    }
    return out
  }, [rows])

  // 只按学号排（服务端给的就是这个顺序）。**不做列头排序**：50 人的表一屏看得完，
  // 想只看未交的有上面的筛选条；换顺序反而让人找不到人。
  const shown = useMemo(
    () =>
      filter === 'all'
        ? rows
        : rows.filter((row) => (filter === 'offline' ? isOffline(row) : row.phase === filter)),
    [rows, filter],
  )

  const run = state?.run ?? snap.run
  const now = Date.now()

  return (
    <>
      {status === 'ended' ? (
        <EndedHead
          state={state}
          rows={rows}
          now={now}
          busy={busy}
          api={api}
          act={act}
          ask={ask}
          online={online}
          refresh={refresh}
        />
      ) : (
        <>
          <section className="row monitorHead">
            <span className="dot dot-running">●</span>
            <span className="strong">已开考 {run?.startedAt != null ? secondClockOf(run.startedAt) : '—'}</span>
            <span className="small muted">
              剩余 {run === null || run === undefined ? '—' : formatRemaining(secondsLeft(run.endAt, now))}
            </span>
            <span className="small muted">
              在线 {state?.counts.online ?? 0} / 名单 {state?.counts.roster ?? rows.length}
            </span>
            <span className="small muted">已交 {state?.counts.submitted ?? 0}</span>
            <span className="spacer" />
            <button
              type="button"
              className="btn danger"
              disabled={busy || !online}
              onClick={() =>
                ask(
                  `将让 ${(state?.counts.notSubmitted ?? 0)} 名未交卷学生立即交卷，并把本场考试标记为已结束。之后不能再开考，但可以重打批次包。`,
                  () => {
                    void act(async () => {
                      const res = await api.admin('/admin/force-submit')
                      await refresh()
                      return res.ok
                        ? { ok: true as const, data: { done: true } }
                        : { ok: false as const, error: res.error ?? '失败' }
                    })
                  },
                )
              }
            >
              强制收卷
            </button>
          </section>

          <section className="row">
            <span className="label">公告</span>
            <input
              type="text"
              className="wide"
              placeholder="例如：还有 10 分钟，注意保存"
              value={notice}
              disabled={busy || !online}
              onChange={(e) => setNotice(e.target.value)}
            />
            <button
              type="button"
              className="btn"
              disabled={busy || !online}
              onClick={() =>
                void act(async () => {
                  const res = await api.admin('/admin/notice', { text: notice })
                  if (res.ok) setNotice('')
                  return res.ok
                    ? { ok: true as const, data: { done: true } }
                    : { ok: false as const, error: res.error ?? '失败' }
                })
              }
            >
              发送
            </button>
            <span className="hint muted small">清空再发 = 撤下横幅</span>
          </section>

          {/* 开考之后只能改结束时刻（开考时刻已锁）；场次页在 running 时根本不渲染 */}
          <section className="row">
            <span className="label">结束时刻</span>
            <input
              type="datetime-local"
              value={endAtInput}
              disabled={busy || !online}
              onChange={(e) => setEndAtInput(e.target.value)}
            />
            <button
              type="button"
              className="btn"
              disabled={busy || !online || !endAtValid}
              title="开考时刻已锁，只能改结束；客户端最多 10 秒后生效（下一次心跳）"
              onClick={() =>
                void act(async () => {
                  const res = await api.admin('/admin/reschedule', {
                    startAt: runStartAt,
                    endAt: new Date(endAtInput).toISOString(),
                  })
                  await refresh()
                  return res.ok
                    ? { ok: true as const, data: { done: true } }
                    : { ok: false as const, error: res.error ?? '失败' }
                })
              }
            >
              应用
            </button>
            <span className="hint muted small">只能改结束时刻；客户端最多 10 秒后生效（下一次心跳）</span>
          </section>
        </>
      )}

      <section className="row filters">
        <span className="small muted">筛选</span>
        {(['all', 'absent', 'not-started', 'in-exam', 'submitting', 'offline', 'submitted'] as Filter[]).map((key) => (
          <button
            key={key}
            type="button"
            className={filter === key ? 'chip chipOn' : 'chip'}
            onClick={() => setFilter(key)}
          >
            {key === 'all' ? '全部' : key === 'offline' ? '离线' : PHASE_TEXT[key]} {counts[key]}
          </button>
        ))}
        {!online && <span className="bad small">服务没在跑，数据是上一次的</span>}
      </section>

      <div className="tableWrap tall">
        <table className="grid">
          <thead>
            <tr>
              <th>学号</th>
              <th>姓名</th>
              <th>状态</th>
              <th>登录</th>
              <th>机器</th>
              <th>心跳</th>
              <th>回执</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 ? (
              <tr>
                <td colSpan={8} className="empty">
                  {rows.length === 0 ? '还没有学生登录' : '这个筛选下没有人'}
                </td>
              </tr>
            ) : (
              shown.map((row) => {
                const ago = secondsAgo(row.lastSeenAt, now)
                return (
                  <tr key={row.studentId}>
                    <td className="mono">{row.studentId}</td>
                    <td>{row.name}</td>
                    <td className={isOffline(row) ? 'bad' : `phase-${row.phase}`}>{phaseText(row)}</td>
                    <td className="mono">{row.loginAt === null ? '—' : clockOf(row.loginAt)}</td>
                    <td className="mono">{row.machineName ?? '—'}</td>
                    <td className={ago !== null && ago > 30 ? 'bad mono' : 'mono'}>
                      {ago === null ? '—' : `${ago} 秒${ago > 30 ? ' ⚠' : ''}`}
                    </td>
                    <td className="mono">{row.submittedAt === null ? '—' : `${clockOf(row.submittedAt)} ✓`}</td>
                    <td>
                      {/* 已交卷的没有可注销的会话；未登录的更没有 */}
                      {(row.phase === 'in-exam' || row.phase === 'not-started') && status !== 'ended' && (
                        <button
                          type="button"
                          className="linkDanger"
                          disabled={busy || !online}
                          onClick={() =>
                            ask(
                              `让 ${row.studentId}（${row.name}）退出登录？该学号的会话会被注销，客户端 10 秒内回到登录页。学生当前页面状态会丢（磁盘每 2 秒有存档，重登可恢复）。`,
                              () => {
                                void act(async () => {
                                  const res = await api.admin('/admin/kick', { studentId: row.studentId })
                                  await refresh()
                                  return res.ok
                                    ? { ok: true as const, data: { done: true } }
                                    : { ok: false as const, error: res.error ?? '失败' }
                                })
                              },
                            )
                          }
                        >
                          退出
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      <section className="row">
        <span className="small muted">
          合计 {rows.length} 人 · 已交 {counts.submitted} · 未交 {rows.length - counts.submitted}
        </span>
        <span className="spacer" />
        <button
          type="button"
          className="btn"
          disabled={busy || !online}
          onClick={() =>
            void act(async () => {
              const res = await api.admin('/admin/export')
              if (res.ok) {
                const data = res.data as { path: string; rows: number }
                setResult(`已导出 ${data.rows} 行：${data.path}`)
              }
              return res.ok
                ? { ok: true as const, data: res.data }
                : { ok: false as const, error: res.error ?? '失败' }
            })
          }
        >
          导出 CSV
        </button>
      </section>

      {result !== null && <section className="row note mono small wrapAny">{result}</section>}
    </>
  )
}

function EndedHead({
  state,
  rows,
  now,
  busy,
  api,
  act,
  ask,
  online,
  refresh,
}: {
  state: AdminState | null
  rows: AdminStudentRow[]
  now: number
  busy: boolean
  api: Bridge
  act: <T>(run: () => Promise<ActionResult<T>>) => Promise<T | null>
  ask: (text: string, ok: () => void) => void
  online: boolean
  refresh: () => Promise<void>
}): React.ReactElement {
  const run = state?.run ?? null
  const missing = rows.filter((row) => row.phase !== 'submitted')
  const batch = state?.batch ?? null
  const collection = state?.collection ?? null
  const canLeave = collection?.done === true

  const leaveHint = canLeave
    ? '停掉这场服务，回场次页准备下一场（旧场次的数据原样留着）'
    : `收卷完成还有 ${collection?.readyInSec ?? 0} 秒`

  /**
   * 回到首页要停服务 —— 还没交的人就再也交不上了。
   *
   * **不硬卡**（2026-11-16 定）：卡在答题页/交卷中的人会让按钮永远灰着，
   * 而一台坏机器不该拖住整场。改成点名前确认：人数、学号、状态都摆出来，由老师决定。
   */
  const leave = (): void => {
    if (missing.length === 0) {
      void act(async () => {
        const res = await api.backToHome()
        if (res.ok) await refresh()
        return res.ok ? { ok: true as const, data: res.data } : { ok: false as const, error: res.error ?? '失败' }
      })
      return
    }
    const listed = missing
      .slice(0, 20)
      .map((row) => `${row.studentId} ${row.name}（${phaseText(row)}）`)
      .join('、')
    ask(
      `还有 ${missing.length} 人没交卷：${listed}${missing.length > 20 ? ' …' : ''}。\n\n` +
        '按「回到首页」会停掉这场服务，这些答卷就再也交不上来了。确定要停吗？',
      () => {
        void act(async () => {
          const res = await api.backToHome()
          if (res.ok) await refresh()
          return res.ok ? { ok: true as const, data: res.data } : { ok: false as const, error: res.error ?? '失败' }
        })
      },
    )
  }

  return (
    <>
      <section className="row monitorHead">
        <span className="dot dot-ended">●</span>
        <span className="strong">
          已结束 {run?.endedAt != null ? secondClockOf(run.endedAt) : run === null ? '—' : ''}
        </span>
        <span className="small muted">
          交卷 {state?.counts.submitted ?? 0} / 名单 {state?.counts.roster ?? rows.length}
        </span>
        <span className="small muted">缺考 {(state?.counts.roster ?? rows.length) - (state?.counts.submitted ?? 0)}</span>
        <span className="small muted">迟到 {state?.counts.late ?? 0}</span>
        <span className="spacer" />
        <button type="button" className="btn" disabled={busy || !canLeave} title={leaveHint} onClick={leave}>
          回到首页
        </button>
      </section>

      {run !== null && (
        <section className="row">
          <span className="small muted">
            场次 {run.examId} · {clockOf(run.startAt)} → {clockOf(run.endAt)}
          </span>
        </section>
      )}

      <section className="row">
        <span className="label">批次包</span>
        {batch === null ? (
          <span className="small muted">
            {canLeave ? '还没打包——下面点「重新打包」' : '收卷完成后会自动导出到批次包位置'}
          </span>
        ) : (
          <span className="value mono small wrapAny ok">
            {batch.path}（{batch.submitted} 份 / {(batch.bytes / 1024).toFixed(0)} KB
            {batch.at === '' ? '' : ` · ${clockOf(batch.at)}`}）
          </span>
        )}
        <span className="spacer" />
        <button
          type="button"
          className="btn"
          disabled={busy || !online || (state?.counts.submitted ?? 0) === 0}
          title="导出到本场选的批次包位置（迟到卷后来又进来时用）"
          onClick={() =>
            void act(async () => {
              const res = await api.admin('/admin/batch')
              if (res.ok) await refresh()
              return res.ok
                ? { ok: true as const, data: res.data }
                : { ok: false as const, error: res.error ?? '失败' }
            })
          }
        >
          重新打包
        </button>
      </section>

      <section className="row note small">
        缺考 {missing.length} 人
        {missing.length > 0 && `：${missing.slice(0, 20).map((row) => `${row.studentId}（${phaseText(row)}）`).join('、')}`}
        {missing.length > 20 && ' …'}
      </section>
    </>
  )
}
