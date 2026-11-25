/**
 * 桌面壳（Electron）注入的桥。
 *
 * **浏览器里没有这个对象**，所以每个字段都必须有回落值 —— 同一份前端产物
 * 既跑在 `http://localhost:5730`（开发/测验）也跑在壳里的 `file://`（正式形态）。
 *
 * 壳的职责边界（见 notes/design/客户端/架构.md §壳）：
 * 只管窗口、进程、日志、生命周期；**不掺和任何产品逻辑**。
 * 所以这里只有几样只读信息 + 一个状态订阅 + 三条锁定通道 + 一条局域发现，
 * 没有"随便什么都能调"的通配接口。
 */
import type { DiscoveredServer, UpdateCheckReply, UpdateDownloadReply, UpdateProgress } from '@hust-exam/shared'
import { EDITION } from './edition.ts'

/** 引擎在壳里的一生。`ready` 之外的状态，界面上都该让用户看见。 */
export type EngineState = 'starting' | 'ready' | 'restarting' | 'failed' | 'stopped'

export interface EngineStatus {
  state: EngineState
  /** 引擎实际监听的端口（壳可能就是复用了已在跑的那个） */
  port: number
  /** 给人看的一句话；`failed` 时是原因 */
  message?: string
}

interface ShellBridge {
  platform: string
  appVersion: string
  /** 日志目录（老师/学生机器出问题要能取） */
  logPath: string
  /** 主机名。心跳上报给服务端，管理端监考页靠它区分"哪一台机器" */
  machineName: string
  /** 装机时写入的服务端地址（`client.json` / 环境变量）。空串 = 没配，只靠发现 */
  serverUrl: string
  /** 配置里的名字，排障用；界面不显示 */
  serverName: string
  /** 局域发现：主进程广播一轮，收集应答（契约 §11.1） */
  discoverServers(timeoutMs?: number): Promise<DiscoveredServer[]>
  /** false = Chromium 沙箱被拦、壳以 `--no-sandbox` 降级运行 */
  sandboxEnabled: boolean
  /** 当前引擎状态快照：壳可能在页面加载前就已就绪，订阅只能拿到之后的变化 */
  getEngineStatus(): EngineStatus
  /** 订阅引擎状态；返回取消订阅函数 */
  onEngineStatus(listener: (status: EngineStatus) => void): () => void
  /**
   * 进入 / 退出全屏锁定。什么时候该锁由界面决定（`session/lock.ts`），壳只照办
   * （规格见 notes/design/客户端/全屏锁定.md）。
   */
  setLocked(locked: boolean): void
  /** 锁定期间点了关闭、被壳拦下：界面要显示那句提示 */
  onCloseBlocked(listener: () => void): () => void
  /** 锁定期间窗口失去焦点（切屏）：界面记一条 `focus-lost`。返回取消订阅函数 */
  onFocusLost(listener: () => void): () => void
  /**
   * 检查更新（`发布与更新.md` §3）。**只有 release 版有**：debug 版没有安装器，
   * 下载到的是分发版安装器，只会把人绕进去。
   */
  update?: UpdateBridge
}

/** 更新检查的桥（主进程干活，这里只转达）。 */
export interface UpdateBridge {
  check(): Promise<UpdateCheckReply>
  download(): Promise<UpdateDownloadReply>
  cancel(): Promise<void>
  openFolder(): Promise<void>
  onProgress(listener: (progress: UpdateProgress) => void): () => void
}

declare global {
  interface Window {
    hustExam?: ShellBridge
  }
}

const bridge: ShellBridge | undefined = typeof window === 'undefined' ? undefined : window.hustExam

/** 是否跑在桌面壳里（浏览器里为 false，界面据此决定要不要显示壳相关提示） */
export const isDesktop = bridge !== undefined

/** 引擎端口：壳给了就用壳的，否则用约定的 5731（见工程配置 §4） */
export function enginePort(): number {
  return bridge?.getEngineStatus().port ?? 5731
}

/** 引擎 WebSocket 地址。前端只走这一条通道。 */
export function engineWsUrl(): string {
  return `ws://127.0.0.1:${enginePort()}/ws`
}

export function appVersion(): string {
  return bridge?.appVersion ?? '0.1.0'
}

/**
 * 主机名。浏览器形态拿不到，返回空串——服务端会把空串记成"未知机器"，不影响考试。
 */
export function machineName(): string {
  return bridge?.machineName ?? ''
}

export function logPath(): string {
  return bridge?.logPath ?? ''
}

/** 装机配置的地址；浏览器里恒为空串（没有配置文件可读） */
export function serverConfigUrl(): string {
  return bridge?.serverUrl ?? ''
}

/** 能不能发现（只有桌面壳里有 UDP 通道） */
export function canDiscoverServers(): boolean {
  return bridge !== undefined && typeof bridge.discoverServers === 'function'
}

/**
 * 广播一轮，拿候选。**永不抛**：发现失败就是"这一轮没有"，
 * 界面停在等待态，不弹错、不打扰学生。
 */
export async function discoverServersNearby(timeoutMs?: number): Promise<DiscoveredServer[]> {
  if (bridge === undefined) return []
  try {
    return await bridge.discoverServers(timeoutMs)
  } catch {
    return []
  }
}

/**
 * 是否仍带 Chromium 沙箱。
 *
 * 壳在起不来时会降级（`--no-sandbox`）并把这件事报上来，界面必须让用户看见——
 * 静默降级等于偷偷降低安全等级，这是不能接受的。
 */
export function isSandboxEnabled(): boolean {
  return bridge?.sandboxEnabled ?? true
}

/**
 * 订阅引擎状态。浏览器里返回空取消函数，调用方可无脑调用。
 * 订阅的同时会用当前快照先回调一次，避免"壳早就 ready 了、界面却一直以为在启动"。
 */
export function onEngineStatus(listener: (status: EngineStatus) => void): () => void {
  if (bridge === undefined) return () => {}
  listener(bridge.getEngineStatus())
  return bridge.onEngineStatus(listener)
}

/**
 * 进入 / 退出全屏锁定。
 *
 * 浏览器里没有壳：这个调用是空操作，于是开发时那一份代码照常跑（锁定只在桌面壳里存在，
 * 见 `客户端/架构.md` §2）。判断该不该锁的是 `session/lock.ts`，这里不做任何判断。
 */
export function setLocked(locked: boolean): void {
  bridge?.setLocked(locked)
}

/** 锁定期间点关闭被拦下。浏览器里返回空取消函数。 */
export function onCloseBlocked(listener: () => void): () => void {
  if (bridge === undefined) return () => {}
  return bridge.onCloseBlocked(listener)
}

/** 锁定期间窗口失焦（切屏）。浏览器里返回空取消函数。 */
export function onFocusLost(listener: () => void): () => void {
  if (bridge === undefined) return () => {}
  return bridge.onFocusLost(listener)
}
/** 有没有"检查更新"这件事：只有桌面壳 + release 版才有。 */
export function canCheckUpdate(): boolean {
  return bridge !== undefined && bridge.update !== undefined && EDITION === 'release'
}

/** 更新检查的桥；浏览器/debug 版里是 undefined，调用方不用自己判空两次。 */
export function updateBridge(): UpdateBridge | undefined {
  return canCheckUpdate() ? bridge?.update : undefined
}