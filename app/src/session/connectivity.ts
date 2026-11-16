/**
 * 连接感知：**所有阶段共用一套"服务还在不在"的判断**。
 *
 * 早先只有首页和登录页会看服务在不在，待考/考试/成功页各自卡过一次
 * （2026-11-16 一天之内被抓出三次），于是每处补一个定时器——这是打补丁。
 * 现在统一成：一个探测（打 `/api/meta`，不碰 presence）+ 一张"断了怎么办"的表。
 *
 * **心跳不在这里**：`/api/heartbeat` 还管四件事——校时、取指令（提前收卷/公告）、
 * 报位置（进没进答题页）、拿最新时间轴。探测只回答"服务还在不在"，
 * 两者职责不重叠，心跳别删。
 *
 * 为什么探测用 meta 而不是心跳：心跳会把这个学号标成"在线"；
 * 交完卷的人不该继续占着监考页的在线数。
 */
import type { Phase } from './useSession'

/**
 * 各阶段"连不上多久 → 回首页"。`null` = 这个阶段不管。
 *
 * - `home`：本来就有"未连接"两态，不动作
 * - `submitting`：**不打断上传**（上传自己会失败并报错，回到考试页再按 30 秒规则）
 * - `submitted` / `ended`：机房半天两场，同一台机器要留给下一班——
 *   服务一关就回首页，否则下一班同学看到的是上一班的回执
 */
export const DROP_AFTER_MS: Record<Phase, number | null> = {
  home: null,
  login: 5_000,
  waiting: 5_000,
  inExam: 30_000,
  submitting: null,
  submitted: 10_000,
  ended: 10_000,
}

/**
 * 各阶段的探测间隔（毫秒）。`null` = 这个阶段不探测。
 *
 * 待考/登录要快（老师一撤发布，学生 5 秒内就该知道）；考试中 5 秒一次就够
 * （30 秒才判死，多打几次只是为了让"最后一次成功"是新鲜的）。
 */
export const PROBE_MS: Record<Phase, number | null> = {
  home: null,
  login: 2_000,
  waiting: 2_000,
  inExam: 5_000,
  submitting: null,
  submitted: 5_000,
  ended: 5_000,
}

/** 这个阶段断了这么久，该不该回首页 */
export function shouldDropToHome(phase: Phase, downMs: number): boolean {
  const limit = DROP_AFTER_MS[phase]
  return limit !== null && downMs >= limit
}

/**
 * 交卷期间：**连续这么久"连不上"就判服务已关闭**，回首页。
 *
 * 这里量的不是"累积失败时长"，而是"连续不可达"——**`5xx` 不算**：
 * 服务答了话只是这次没成，下一次重试很可能就成功，回首页才是真的坏事。
 *
 * 为什么可以自动回：服务一停，这份卷在系统里就已经交不上了 ——
 * 场次 `ended` 之后 `/api/login` 直接 403，产品里也没有"重开已结束场次"的路径。
 * 继续停在重试屏只是让这台机器占着不能给下一班，换不来任何机会。
 *
 * 为什么是 30 秒：机房交换机抽风通常十几秒内恢复；连续 30 秒不可达基本只可能是服务没了。
 */
export const SUBMIT_GIVE_UP_MS = 30_000

/** 到这个时长先把文案换成"连不上服务端，稍后自动回首页"，别让人以为程序死了 */
export const SUBMIT_WARN_MS = 20_000

export type SubmitOffline = 'ok' | 'warn' | 'give-up'

/** 交卷重试期间，按"连续连不上多久"决定下一步 */
export function submitOfflineOf(offlineMs: number): SubmitOffline {
  if (offlineMs >= SUBMIT_GIVE_UP_MS) return 'give-up'
  if (offlineMs >= SUBMIT_WARN_MS) return 'warn'
  return 'ok'
}
