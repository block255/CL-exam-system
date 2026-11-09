/**
 * 预加载脚本（骨架版）。
 *
 * 安全基线：渲染进程 sandbox + contextIsolation，能力一律经 contextBridge 显式暴露。
 * 现在只暴露只读的平台信息；引擎端口/IPC 通道在接线时再逐个加，不加通配接口。
 */
import { contextBridge } from 'electron'

contextBridge.exposeInMainWorld('hustExam', {
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
})
