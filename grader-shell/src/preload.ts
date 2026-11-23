/** 预加载脚本：页面唯一的对外通道。不暴露通配 invoke。 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  CHANNELS,
  type AppInfo,
  type AdoptPathsResult,
  type ExportRequest,
  type ExportResult,
  type FilePick,
  type GradeProgress,
  type GradeState,
  type PairResult,
  type PreflightResult,
  type RecordDeleteResult,
  type RecordListResult,
  type RerunRequest,
  type RerunResponse,
  type SaveResult,
  type SaveState,
  type ScoreRequest,
  type ScoreResult,
  type StartRequest,
  type StartResult,
  type StudentDetail,
  type StudentResult,
} from './ipc.ts'

function subscribePayload<T>(channel: string, listener: (payload: T) => void): () => void {
  const wrapped = (_event: IpcRendererEvent, payload: T): void => listener(payload)
  ipcRenderer.on(channel, wrapped)
  return () => {
    ipcRenderer.removeListener(channel, wrapped)
  }
}

const api = {
  appInfo: (): Promise<AppInfo> => ipcRenderer.invoke(CHANNELS.appInfo) as Promise<AppInfo>,
  openBatch: (): Promise<FilePick> => ipcRenderer.invoke(CHANNELS.openBatch) as Promise<FilePick>,
  openAnswer: (): Promise<FilePick> => ipcRenderer.invoke(CHANNELS.openAnswer) as Promise<FilePick>,
  adoptPaths: (batchPath: string, answerPath: string): Promise<AdoptPathsResult> =>
    ipcRenderer.invoke(CHANNELS.adoptPaths, batchPath, answerPath) as Promise<AdoptPathsResult>,
  pair: (): Promise<PairResult> => ipcRenderer.invoke(CHANNELS.pair) as Promise<PairResult>,
  preflight: (): Promise<PreflightResult> =>
    ipcRenderer.invoke(CHANNELS.preflight) as Promise<PreflightResult>,
  start: (request: StartRequest): Promise<StartResult> =>
    ipcRenderer.invoke(CHANNELS.start, request) as Promise<StartResult>,
  stop: (): Promise<void> => ipcRenderer.invoke(CHANNELS.stop) as Promise<void>,
  loadResults: (): Promise<unknown> => ipcRenderer.invoke(CHANNELS.loadResults) as Promise<unknown>,
  studentDetail: (studentId: string): Promise<StudentDetail> =>
    ipcRenderer.invoke(CHANNELS.studentDetail, studentId) as Promise<StudentDetail>,
  score: (request: ScoreRequest): Promise<ScoreResult> =>
    ipcRenderer.invoke(CHANNELS.score, request) as Promise<ScoreResult>,
  exportResults: (request: ExportRequest): Promise<ExportResult> =>
    ipcRenderer.invoke(CHANNELS.exportResults, request) as Promise<ExportResult>,
  reset: (): Promise<void> => ipcRenderer.invoke(CHANNELS.reset) as Promise<void>,
  save: (): Promise<SaveResult> => ipcRenderer.invoke(CHANNELS.save) as Promise<SaveResult>,
  records: (): Promise<RecordListResult> => ipcRenderer.invoke(CHANNELS.records) as Promise<RecordListResult>,
  recordOpen: (batchId: string): Promise<PairResult> =>
    ipcRenderer.invoke(CHANNELS.recordOpen, batchId) as Promise<PairResult>,
  recordDelete: (batchId: string): Promise<RecordDeleteResult> =>
    ipcRenderer.invoke(CHANNELS.recordDelete, batchId) as Promise<RecordDeleteResult>,
  rerun: (request: RerunRequest): Promise<RerunResponse> =>
    ipcRenderer.invoke(CHANNELS.rerun, request) as Promise<RerunResponse>,
  rerunCancel: (): Promise<void> => ipcRenderer.invoke(CHANNELS.rerunCancel) as Promise<void>,
  onProgress: (listener: (progress: GradeProgress) => void): (() => void) =>
    subscribePayload(CHANNELS.progress, listener),
  onStudent: (listener: (result: StudentResult) => void): (() => void) =>
    subscribePayload(CHANNELS.student, listener),
  onState: (listener: (state: GradeState) => void): (() => void) =>
    subscribePayload(CHANNELS.state, listener),
  onSaveState: (listener: (state: SaveState) => void): (() => void) =>
    subscribePayload(CHANNELS.saveState, listener),
}

contextBridge.exposeInMainWorld('hustGrader', api)
