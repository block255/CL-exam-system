/**
 * 沙箱降级开关。
 *
 * 为什么不在应用内部做"自愈"：Chromium 沙箱起不来时，进程在**加载我们的代码之前**
 * 就退了（0x80000003），应用里任何逻辑都来不及跑。所以重试只能由外面那层做 ——
 * 见 `desktop/launcher/launcher.c`：它先带沙箱跑，失败就设 `HUST_EXAM_NO_SANDBOX=1`
 * 再跑一次。
 *
 * 这个文件只负责"读到那个标志就降级，并让界面知道"。
 * **绝不静默降级**：界面上会挂一条提示，日志里也会写原因。
 */
import { app } from 'electron'

export interface SandboxDecision {
  /** false = 本次以 --no-sandbox 运行 */
  enabled: boolean
  /** 给日志看的一句话 */
  reason: string
}

/**
 * 在 `app.whenReady()` **之前**调用（要能 appendSwitch）。
 * 启动器已经带了 `--no-sandbox`，这里再 appendSwitch 一次是幂等的保险。
 */
export function decideSandbox(): SandboxDecision {
  if (process.env.HUST_EXAM_NO_SANDBOX !== '1') {
    return { enabled: true, reason: '沙箱正常' }
  }
  app.commandLine.appendSwitch('no-sandbox')
  return { enabled: false, reason: '启动器判定本机 Chromium 沙箱起不来，已降级运行' }
}
