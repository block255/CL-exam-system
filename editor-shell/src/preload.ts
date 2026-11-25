/**
 * 预加载脚本：渲染进程唯一的对外通道。
 *
 * 照客户端的规矩（`desktop/src/preload.ts`）：
 * - `contextIsolation` + `sandbox`，**不暴露通配接口**（没有 `invoke(方法名, …)`）；
 * - **不 import 主进程模块**，只 import 通道常量与纯类型；
 * - 页面拿不到 `ipcRenderer`，只能调下面这几个方法。
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { UpdateCheckReply, UpdateDownloadReply, UpdateProgress } from '@hust-exam/shared'
import {
  CHANNELS,
  type AppInfo,
  type ExportDraftRequest,
  type ExportResult,
  type OpenDraftResult,
  type ReferenceProgress,
  type ReferenceRequest,
  type ReferenceResult,
  type SaveDraftRequest,
  type SaveDraftResult,
  type TextMenuChoice,
  type TextMenuRequest,
} from './ipc.ts'

function subscribe(channel: string, listener: () => void): () => void {
  const wrapped = (): void => listener()
  ipcRenderer.on(channel, wrapped)
  return () => {
    ipcRenderer.removeListener(channel, wrapped)
  }
}

function subscribePayload<T>(channel: string, listener: (payload: T) => void): () => void {
  const wrapped = (_event: IpcRendererEvent, payload: T): void => listener(payload)
  ipcRenderer.on(channel, wrapped)
  return () => {
    ipcRenderer.removeListener(channel, wrapped)
  }
}

const api = {
  appInfo: (): Promise<AppInfo> => ipcRenderer.invoke(CHANNELS.appInfo) as Promise<AppInfo>,
  openDraft: (): Promise<OpenDraftResult> => ipcRenderer.invoke(CHANNELS.openDraft) as Promise<OpenDraftResult>,
  saveDraft: (request: SaveDraftRequest): Promise<SaveDraftResult> =>
    ipcRenderer.invoke(CHANNELS.saveDraft, request) as Promise<SaveDraftResult>,
  saveDraftAs: (request: SaveDraftRequest): Promise<SaveDraftResult> =>
    ipcRenderer.invoke(CHANNELS.saveDraftAs, request) as Promise<SaveDraftResult>,
  exportDraft: (request: ExportDraftRequest): Promise<ExportResult> =>
    ipcRenderer.invoke(CHANNELS.exportDraft, request) as Promise<ExportResult>,
  /** 用参考解生成期望输出；进度走 `onReferenceProgress`，取消用 `cancelReference` */
  generateReference: (request: ReferenceRequest): Promise<ReferenceResult> =>
    ipcRenderer.invoke(CHANNELS.generateReference, request) as Promise<ReferenceResult>,
  cancelReference: (): Promise<void> => ipcRenderer.invoke(CHANNELS.cancelReference) as Promise<void>,
  onReferenceProgress: (listener: (progress: ReferenceProgress) => void): (() => void) =>
    subscribePayload(CHANNELS.referenceProgress, listener),
  /** 文本框右键菜单（主进程弹原生 Menu）；选了「挖空」就回 'dig' */
  showTextMenu: (request: TextMenuRequest): Promise<TextMenuChoice> =>
    ipcRenderer.invoke(CHANNELS.textMenu, request) as Promise<TextMenuChoice>,
  /** 页面有没有"没存下来"的改动；壳据此决定关窗时要不要拦 */
  setDirty: (dirty: boolean): void => {
    ipcRenderer.send(CHANNELS.dirty, dirty === true)
  },
  /** 关窗时选了「保存并退出」：壳让页面先存一次 */
  onSaveAndClose: (listener: () => void): (() => void) => subscribe(CHANNELS.requestSaveAndClose, listener),
  /** 存好了，可以关 */
  closeReady: (): void => {
    ipcRenderer.send(CHANNELS.closeReady)
  },
  /** 没存成（`message` 为 null = 老师自己取消了保存）*/
  closeFailed: (message: string | null): void => {
    ipcRenderer.send(CHANNELS.closeFailed, message)
  },
  /**
   * 检查更新（`发布与更新.md` §3）：只在人点「检查更新」时联网。
   * 界面只拿结果（版本号、说明、进度、路径），拿不到 url / sha / 目录。
   *
   * 通道名照抄客户端那条桥（`desktop-kit` 的 `UPDATE_CHANNELS`），四个壳共用同一组；
   * 这里写字面量而不是 import 那个常量，是为了不让预加载脚本依赖主进程模块。
   */
  update: {
    check: (): Promise<UpdateCheckReply> => ipcRenderer.invoke('update:check') as Promise<UpdateCheckReply>,
    download: (): Promise<UpdateDownloadReply> =>
      ipcRenderer.invoke('update:download') as Promise<UpdateDownloadReply>,
    cancel: (): Promise<void> => ipcRenderer.invoke('update:cancel') as Promise<void>,
    openFolder: (): Promise<void> => ipcRenderer.invoke('update:open-folder') as Promise<void>,
    onProgress: (listener: (progress: UpdateProgress) => void): (() => void) =>
      subscribePayload('update:progress', listener),
  },
}

contextBridge.exposeInMainWorld('hustEditor', api)
