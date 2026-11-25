/**
 * 预加载脚本：渲染进程唯一的对外通道。
 *
 * 安全基线：`contextIsolation` + `sandbox`，**不暴露通配接口**（没有 `invoke(method, ...)` 这种东西）。
 * 只给五样只读信息 + 一个状态订阅 + 三条锁定通道 + 一条局域发现 + 一组检查更新，见 `app/src/shell.ts`
 * 的 ShellBridge —— 两边必须对得上。
 *
 * 注意：这里**不要** import 主进程的模块（会把 node:child_process 之类带进渲染进程的 bundle）。
 * 状态类型在两处各写一份，是很小的重复，换的是"预加载脚本不依赖主进程代码"。
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { DiscoveredServer, UpdateCheckReply, UpdateDownloadReply, UpdateProgress } from '@hust-exam/shared'

interface EngineStatus {
  state: 'starting' | 'ready' | 'restarting' | 'failed' | 'stopped'
  port: number
  message?: string
}

function argValue(prefix: string, fallback: string): string {
  const hit = process.argv.find((arg) => arg.startsWith(prefix))
  return hit === undefined ? fallback : hit.slice(prefix.length)
}

let last: EngineStatus = { state: 'starting', port: 5731 }
const listeners = new Set<(status: EngineStatus) => void>()
const closeBlockedListeners = new Set<() => void>()
const focusLostListeners = new Set<() => void>()

ipcRenderer.on('engine:status', (_event, status: EngineStatus) => {
  last = status
  for (const listener of listeners) listener(status)
})

// 锁定期间点关闭：主进程已经 `preventDefault` 了窗口，这里只负责让界面说话
ipcRenderer.on('lock:close-blocked', () => {
  for (const listener of closeBlockedListeners) listener()
})

// 锁定期间切屏：主进程只在锁定态发这条，界面记一条审计（规格 §3.3）
ipcRenderer.on('lock:focus-lost', () => {
  for (const listener of focusLostListeners) listener()
})

contextBridge.exposeInMainWorld('hustExam', {
  platform: process.platform,
  appVersion: argValue('--hust-version=', '0.1.0'),
  logPath: argValue('--hust-log-dir=', ''),
  /** false = 本次以 --no-sandbox 运行（Chromium 沙箱被拦），界面要提示 */
  sandboxEnabled: argValue('--hust-sandbox=', '1') === '1',
  /** 主机名：心跳上报给服务端，监考页靠它显示"哪一台机器" */
  machineName: argValue('--hust-machine=', ''),
  /** 装机时写入的服务端地址（client.json / 环境变量）。空串 = 没配，只靠发现 */
  serverUrl: argValue('--hust-server-url=', ''),
  serverName: argValue('--hust-server-name=', ''),
  /** 局域发现：主进程广播一轮再回来（渲染进程是沙箱，没有 UDP） */
  discoverServers: (timeoutMs?: number): Promise<DiscoveredServer[]> =>
    ipcRenderer.invoke('server:discover', timeoutMs) as Promise<DiscoveredServer[]>,
  /** 同步取当前快照：页面可能在壳就绪之后才加载，只靠订阅会漏掉那一次 */
  getEngineStatus: (): EngineStatus => last,
  /** 订阅后续变化；返回取消订阅函数 */
  onEngineStatus: (listener: (status: EngineStatus) => void): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  /** 进入 / 退出全屏锁定（单向下行：什么时候锁由界面按阶段决定） */
  setLocked: (locked: boolean): void => {
    ipcRenderer.send('lock:set', locked === true)
  },
  /** 锁定期间点关闭被拦下 */
  onCloseBlocked: (listener: () => void): (() => void) => {
    closeBlockedListeners.add(listener)
    return () => {
      closeBlockedListeners.delete(listener)
    }
  },
  /** 锁定期间切屏 */
  onFocusLost: (listener: () => void): (() => void) => {
    focusLostListeners.add(listener)
    return () => {
      focusLostListeners.delete(listener)
    }
  },
  /**
   * 检查更新（`发布与更新.md` §3）：只在人点「检查更新」时联网。
   * 界面只拿结果（版本号、说明、进度、路径），拿不到 url / sha / 目录。
   */
  update: {
    check: (): Promise<UpdateCheckReply> => ipcRenderer.invoke('update:check') as Promise<UpdateCheckReply>,
    download: (): Promise<UpdateDownloadReply> => ipcRenderer.invoke('update:download') as Promise<UpdateDownloadReply>,
    cancel: (): Promise<void> => ipcRenderer.invoke('update:cancel') as Promise<void>,
    openFolder: (): Promise<void> => ipcRenderer.invoke('update:open-folder') as Promise<void>,
    onProgress: (listener: (progress: UpdateProgress) => void): (() => void) => {
      const wrapped = (_event: IpcRendererEvent, progress: UpdateProgress): void => listener(progress)
      ipcRenderer.on('update:progress', wrapped)
      return () => {
        ipcRenderer.removeListener('update:progress', wrapped)
      }
    },
  },
})
