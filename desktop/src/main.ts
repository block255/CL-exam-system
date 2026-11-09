/**
 * Electron 主进程（骨架版）。
 *
 * 职责边界（详见 notes/design/架构方案.md）：
 *  - 壳：开窗口、读环境变量、决定加载开发服务器还是构建产物
 *  - 引擎：**这里将来要拉起引擎子进程**（不是塞进主进程），并把它上报的端口告诉渲染进程
 *
 * 现在只做「能开一个窗口」，引擎接线在 engine 批次里加。
 */
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'

/** 开发期指向 Vite（默认 5730）；不设则加载 app/dist 的构建产物 */
const DEV_URL = process.env.HUST_EXAM_DEV_URL

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#1e1e1e',
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  win.once('ready-to-show', () => win.show())

  if (DEV_URL) {
    void win.loadURL(DEV_URL)
  } else {
    // 产物路径：desktop/dist/main.cjs → ../../app/dist/index.html
    void win.loadFile(join(__dirname, '..', '..', 'app', 'dist', 'index.html'))
  }
}

app.whenReady().then(() => {
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
