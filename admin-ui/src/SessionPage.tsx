/**
 * 屏 A · 场次页（`idle` / `ready`）。
 *
 * `idle` 时**服务还没起**：这一屏读的是壳主进程给的快照（选卷/名单/看自检），
 * 按了「准备开始考试」、探活通过之后，同一个页面改看 `/admin/*` 的数据。
 */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { ActionResult, Bridge, RosterRole, RosterView, SessionSummary, Snapshot } from './bridge'
import { clockOf, toLocalInput } from './format'

const STATUS_TEXT: Record<string, string> = {
  idle: '未就绪',
  ready: '已发布',
  running: '已开考',
  ended: '已结束',
}

const ROLE_TEXT: Record<RosterRole, string> = {
  ignore: '忽略',
  studentId: '学号',
  name: '姓名',
  password: '密码',
}

/** 0 → A、1 → B……名单里说"贴的是哪一列"用字母最直观（和 Excel 一致） */
function columnLetter(col: number): string {
  let n = col
  let out = ''
  do {
    out = String.fromCharCode(65 + (n % 26)) + out
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return out
}

export interface SessionProps {
  snap: Snapshot
  busy: boolean
  api: Bridge
  act: <T>(run: () => Promise<ActionResult<T>>) => Promise<T | null>
  ask: (text: string, ok: () => void) => void
  setSnap: (snap: Snapshot) => void
  refresh: () => Promise<void>
}

export default function SessionPage(props: SessionProps): React.ReactElement {
  const { snap, busy, api, act, ask, setSnap, refresh } = props
  const [expanded, setExpanded] = useState(false)
  const [startAt, setStartAt] = useState('')
  const [minutes, setMinutes] = useState('20')
  /** 历史场次（只读）：展开哪一行、列表本身 */
  const [historyOpen, setHistoryOpen] = useState(false)
  const [history, setHistory] = useState<SessionSummary[] | null>(null)
  const [openDir, setOpenDir] = useState<string | null>(null)

  const toggleHistory = (): void => {
    if (historyOpen) {
      setHistoryOpen(false)
      return
    }
    void act(async () => {
      const result = await api.listSessions()
      if (result.ok) {
        setHistory(result.data)
        setHistoryOpen(true)
      }
      return result
    })
  }

  // 时间输入框不能空着。
  //
  // **有 run.json 时，每次 run 只套一次**（`appliedRun` 记住套过哪个 run）：
  // 早先这里是无条件覆盖，而依赖里又带着 `startAt`，于是老师每改一个字就被写回
  // `run.startAt`——看起来像"输入框被禁用"，其实是"改完立刻被自己顶回去"（2026-11-15 踩过）。
  const appliedRun = useRef<string | null>(null)
  useEffect(() => {
    if (snap.run !== null) {
      const key = `${snap.run.examId}|${snap.run.startAt}|${snap.run.endAt}`
      if (appliedRun.current === key) return
      appliedRun.current = key
      setStartAt(toLocalInput(snap.run.startAt))
      const diff = Math.round((Date.parse(snap.run.endAt) - Date.parse(snap.run.startAt)) / 60_000)
      if (Number.isFinite(diff) && diff > 0) setMinutes(String(diff))
      return
    }
    if (startAt !== '') return
    const start = new Date(Date.now() + 10 * 60_000)
    start.setSeconds(0, 0)
    setStartAt(toLocalInput(start.toISOString()))
  }, [snap.run, startAt])

  // 选了卷、还没有场次 → 时长用卷里的**默认时长**（`paper.durationMin`）。
  // **每份卷只套一次**：老师手改过之后，刷新快照不该把他的手改冲掉。
  const appliedPaper = useRef<string | null>(null)
  useEffect(() => {
    if (snap.run !== null || snap.paper === null) return
    if (appliedPaper.current === snap.paper.path) return
    appliedPaper.current = snap.paper.path
    setMinutes(String(snap.paper.durationMin))
  }, [snap.paper, snap.run])

  const roster = snap.roster
  const ledger = snap.ledger
  const status = snap.run?.status ?? (snap.server.up ? 'ready' : 'idle')
  const frozen = status !== 'idle'

  return (
    <>
      <section className="row">
        <span className="label">场次</span>
        <span className="value mono">{snap.paper?.examId ?? snap.run?.examId ?? '—'}</span>
        {snap.sourceDir === null && <span className="hintInline">新场次：按「准备开始考试」后自动建目录</span>}
        <span className="spacer" />
        <button type="button" className="ghost" disabled={busy} onClick={toggleHistory}>
          {historyOpen ? '收起历史场次 ▴' : '历史场次 ▾'}
        </button>
      </section>

      {historyOpen && (
        <section className="historyPanel">
          <div className="tableWrap">
            <table className="grid">
              <thead>
                <tr>
                  <th>场次</th>
                  <th>状态</th>
                  <th>起止</th>
                  <th>交卷</th>
                  <th>批次包</th>
                </tr>
              </thead>
              <tbody>
                {history === null || history.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="empty">
                      数据根里还没有场次
                    </td>
                  </tr>
                ) : (
                  history.map((item) => (
                    <Fragment key={item.dir}>
                      <tr
                        style={{ cursor: 'pointer' }}
                        onClick={() => setOpenDir(openDir === item.dir ? null : item.dir)}
                      >
                        <td className="mono">
                          {item.name}
                          <div className="small muted">
                            {item.examId}
                            {item.title === '' ? '' : ` · ${item.title}`}
                          </div>
                        </td>
                        <td>{STATUS_TEXT[item.status] ?? item.status}</td>
                        <td className="mono small">
                          {clockOf(item.startAt)} → {clockOf(item.endAt)}
                        </td>
                        <td className="mono">{item.receipts}</td>
                        <td className="mono small">
                          {item.batch === null ? '—' : `${(item.batch.bytes / 1024).toFixed(0)} KB · ${clockOf(item.batch.at)}`}
                        </td>
                      </tr>
                      {openDir === item.dir && (
                        <tr>
                          <td colSpan={5} className="mono small wrapAny">
                            文件夹 <span className="ok">{item.dir}</span>
                            <br />
                            批次包 {item.batch === null ? '还没打过' : item.batch.path}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <span className="hint muted small">只读：直接看磁盘上的 run.json / 回执 / 批次记录，不启动服务</span>
        </section>
      )}

      {snap.sourceDir !== null && (
        <section className="row">
          <span className="label">目录</span>
          <span className="value mono small grow">{snap.sourceDir}</span>
          <span className="hintInline">这一场就写在这里</span>
        </section>
      )}

      <section className="row">
        <span className="label">试卷</span>
        <button
          type="button"
          className="btn"
          aria-label="选择试卷文件"
          disabled={busy || frozen}
          onClick={() =>
            void act(async () => {
              const result = await api.pickPaper()
              if (result.ok) await refresh()
              return result
            })
          }
        >
          选择文件…
        </button>
        <span className="value mono small">{snap.paper?.fileName ?? '尚未选择'}</span>
      </section>

      {snap.paper !== null && (
        <section className="row indent">
          <div className="paperCard">
            <div className="paperTitle">{snap.paper.title}</div>
            <div className="paperMeta">
              {snap.paper.sectionCount} 个部分 · {snap.paper.questionCount} 题 · 满分 {snap.paper.maxTotal}
            </div>
            <div className="paperMeta mono">sha256 {snap.paper.sha256.slice(0, 12)}…</div>
          </div>
        </section>
      )}

      <section className="row">
        <span className="label">名单</span>
        <button
          type="button"
          className="btn"
          aria-label="选择名单文件"
          disabled={busy || frozen}
          onClick={() =>
            void act(async () => {
              const result = await api.pickRoster()
              if (result.ok) {
                setExpanded(true)
                await refresh()
              }
              return result
            })
          }
        >
          选择文件…
        </button>
        {roster === null ? (
          <span className="value small">尚未选择（.xlsx / .csv / .json）</span>
        ) : (
          <>
            <span className={`value small ${roster.errors.length > 0 ? 'bad' : 'ok'}`}>
              {roster.file} · {roster.students.length} 人
              {roster.errors.length > 0 ? ` · ${roster.errors.length} 个问题` : ' · 学号/姓名/密码 ✓'}
            </span>
            <button type="button" className="ghost" onClick={() => setExpanded((v) => !v)}>
              {expanded ? '收起解析结果 ▴' : '展开解析结果 ▾'}
            </button>
          </>
        )}
      </section>

      {expanded && roster !== null && <RosterPanel roster={roster} />}

      <section className="row">
        <span className="label">批次包</span>
        <button
          type="button"
          className="btn"
          aria-label="选择批次包输出目录"
          disabled={busy || frozen}
          onClick={() =>
            void act(async () => {
              const result = await api.pickBatchDir()
              if (result.ok) setSnap(result.data)
              return result
            })
          }
        >
          选择目录…
        </button>
        <span className={`value mono small ${snap.batchDir === null ? '' : 'ok'}`}>
          {snap.batchDir ?? '尚未选择（收卷完成后自动导到这里：U 盘 / 桌面都行）'}
        </span>
      </section>

      <section className="row">
        <span className="label">时间</span>
        <span className="small">开始</span>
        <input
          type="datetime-local"
          value={startAt}
          disabled={busy || status === 'ended' || status === 'running'}
          title={status === 'running' ? '已经开考，开考时刻不能再改（只能改结束时刻）' : undefined}
          onChange={(e) => setStartAt(e.target.value)}
        />
        <span className="small">时长</span>
        <input
          type="number"
          min="1"
          max="600"
          className="narrow"
          value={minutes}
          disabled={busy || status === 'ended'}
          onChange={(e) => setMinutes(e.target.value)}
        />
        <span className="small">分钟</span>
        {/* 算出来的结束时刻紧跟着时长（放最右边要跨半个屏幕去找） */}
        <span className="small muted">
          结束 {endOf(startAt, minutes) === '' ? '—' : clockOf(endOf(startAt, minutes))}
        </span>
        {(status === 'ready' || status === 'running') && (
          <button
            type="button"
            className="btn"
            disabled={busy || snap.server.adminOk === false || endOf(startAt, minutes) === ''}
            onClick={() =>
              void act(async () => {
                const end = endOf(startAt, minutes)
                const result = await api.admin('/admin/reschedule', {
                  startAt: new Date(startAt).toISOString(),
                  endAt: end,
                })
                await refresh()
                return result.ok
                  ? { ok: true as const, data: { done: true } }
                  : { ok: false as const, error: result.error ?? '失败' }
              })
            }
          >
            应用时间
          </button>
        )}
        <span className="spacer" />
      </section>

      <section className="row">
        <span className="label">自检</span>
        <Checks snap={snap} />
      </section>

      <section className="row actions">
        <span className="spacer" />
        {snap.server.up && (
          <span className="serverNote">
            服务在跑{snap.server.owned ? '（本面板拉起）' : '（不是本面板拉起的）'}
          </span>
        )}
        {snap.server.up && !snap.server.adminOk && (
          <span className="serverWarn">
            8080 上有个服务在跑，但管理口令对不上 —— 多半是开发控制台起的。先去控制台停掉它再发布。
          </span>
        )}
        {snap.server.up && snap.server.adminOk && snap.server.remoteDataRoot !== snap.sourceDir && (
          <span className="serverWarn">
            8080 上那个服务用的是另一个数据根（{snap.server.remoteDataRoot ?? '未知'}），不是本面板这个。
            先把它停掉再发布（正常关窗就会停服务；面板崩溃重开时会自动接上正在跑的那一场）。
          </span>
        )}
        {status === 'ready' && (
          <>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const result = await api.unpublish()
                  await refresh()
                  return result
                })
              }
            >
              撤销发布
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={busy}
              onClick={() =>
                ask('现在就把开考时刻改成此刻，已登录的学生会立即翻页；结束时刻不变。', () => {
                  void act(async () => {
                    const result = await api.admin('/admin/start')
                    await refresh()
                    return result.ok
                      ? { ok: true as const, data: { done: true } }
                      : { ok: false as const, error: result.error ?? '失败' }
                  })
                })
              }
            >
              强制开始考试
            </button>
          </>
        )}
        {status === 'idle' && (
          <button
            type="button"
            className="btn primary"
            disabled={busy || !readyToPrepare(snap, startAt, minutes)}
            onClick={() =>
              void act(async () => {
                const end = endOf(startAt, minutes)
                const result = await api.prepare(new Date(startAt).toISOString(), end)
                if (result.ok) setSnap(result.data)
                return result
              })
            }
          >
            {busy ? '正在启动服务…' : '准备开始考试'}
          </button>
        )}
      </section>

      {ledger !== null && !ledger.empty && (
        <section className="row warnbar">
          这个数据目录里已经有上一场的账本（{ledger.receipts} 个回执）。 换个空目录，或
          <button
            type="button"
            className="linkBtn"
            disabled={busy}
            onClick={() =>
              ask('清空并重建会删掉这个目录里本程序产生的全部文件（含提交与批次包）。这一步不可撤销。', () => {
                void act(async () => {
                  const result = await api.resetDataRoot()
                  await refresh()
                  return result
                })
              })
            }
          >
            清空并重建
          </button>
          。
        </section>
      )}

      {status === 'ended' && <section className="row note">这一场已结束，看「收卷」那一屏。</section>}
    </>
  )
}

function endOf(startAt: string, minutes: string): string {
  const start = Date.parse(startAt)
  const min = Number(minutes)
  if (Number.isNaN(start) || !Number.isFinite(min) || min <= 0) return ''
  return new Date(start + min * 60_000).toISOString()
}

function readyToPrepare(snap: Snapshot, startAt: string, minutes: string): boolean {
  // **只看表单齐不齐**：试卷 + 名单 + 时间 + 批次包位置。
  // 目录不是条件——新场次的目录是按下这个按钮之后才建的；
  // 账本也不是条件——对了要写进哪个目录、那目录有没有旧东西，由 prepare() 自己说清楚。
  if (snap.paper === null || snap.roster === null) return false
  if (snap.roster.errors.length > 0) return false
  if (snap.batchDir === null || snap.batchDir === '') return false
  if (startAt === '' || endOf(startAt, minutes) === '') return false
  return true
}

function Checks({ snap }: { snap: Snapshot }): React.ReactElement {
  const items = useMemo(() => {
    const list = [
      { ok: snap.paper !== null, text: '试卷' },
      { ok: snap.roster !== null && snap.roster.errors.length === 0, text: '名单' },
      { ok: snap.batchDir !== null && snap.batchDir !== '', text: '批次包位置' },
    ]
    // 「账本」只是信息：启动探测接上一场时，顺便看看那个目录里有没有东西。
    // 它**不参与**"能不能开始"，只在你真要写进一个用过的目录时由 prepare 报出来。
    if (snap.sourceDir !== null) list.push({ ok: snap.ledger !== null && snap.ledger.empty, text: '目录是空的' })
    return list
  }, [snap])

  return (
    <span className="checks">
      {items.map((item) => (
        <span key={item.text} className={item.ok ? 'checkOk' : 'checkBad'}>
          {item.ok ? '✓' : '✗'} {item.text}
        </span>
      ))}
    </span>
  )
}

/**
 * 解析结果的展开区。
 *
 * **没有任何"改角色"的控件**（2026-11-15 定）：识别不到就报错、让老师回 Excel 改，
 * 不给他做列映射——那是把机器的活推给人，而且一份七列的名单就是七个下拉框。
 * 这里只把"贴到哪一列"读给他看，方便一眼确认没贴错。
 */
function RosterPanel({ roster }: { roster: RosterView }): React.ReactElement {
  const preview = roster.rows.slice(0, 60)
  const cols = roster.headers.length
  const mapped = (['studentId', 'name', 'password'] as const)
    .map((role) => ({ role, col: roster.roles.indexOf(role) }))
    .filter((item) => item.col >= 0)

  return (
    <section className="panel">
      <div className="panelHead">
        <span>
          {roster.format === 'xlsx' ? `工作表「${roster.sheet ?? '—'}」` : roster.format.toUpperCase()}
          {roster.encoding === 'gb18030' ? ' · GB18030' : ''}
          {roster.format === 'json'
            ? ''
            : roster.headerRow >= 0
              ? ` · 第 ${roster.headerRow + 1} 行是表头`
              : ' · 没识别到表头'}
          {' · '}
          {roster.rows.length} 行数据
        </span>
      </div>

      <div className="colMap">
        {mapped.map(({ role, col }) => (
          <span key={role} className="colMapItem">
            <b>{ROLE_TEXT[role]}</b>
            <span className="muted">←</span>
            <span className="mono">
              {columnLetter(col)} 列「{roster.headers[col] ?? ''}」
            </span>
          </span>
        ))}
        {mapped.length === 0 && <span className="muted small">一个字段都没识别到</span>}
      </div>

      <div className="tableWrap">
        <table className="grid">
          <thead>
            <tr>
              {roster.headers.map((name, col) => (
                <th key={col}>{name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.map((row, i) => (
              <tr key={i}>
                {Array.from({ length: cols }, (_, col) => (
                  <td key={col}>{row[col] ?? ''}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {roster.rows.length > preview.length && (
        <div className="hint muted small">
          只显示前 {preview.length} 行，共 {roster.rows.length} 行
        </div>
      )}

      {roster.errors.length > 0 && (
        <ul className="errList">
          {roster.errors.slice(0, 12).map((text, i) => (
            <li key={i}>{text}</li>
          ))}
          {roster.errors.length > 12 && <li>…还有 {roster.errors.length - 12} 条</li>}
        </ul>
      )}
      {roster.warnings.length > 0 && (
        <ul className="warnList">
          {roster.warnings.map((text, i) => (
            <li key={i}>{text}</li>
          ))}
        </ul>
      )}
    </section>
  )
}
