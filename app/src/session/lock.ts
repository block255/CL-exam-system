/**
 * 全屏锁定：哪个阶段该锁窗口。
 *
 * 规格见 notes/design/客户端/全屏锁定.md §2：**进入登录页**开始锁，
 * 回到首页 / 成功页 / 结束页解除。
 *
 * 为什么单独一个文件：这是整条规格里唯一可测的部分。壳只负责照布尔值办事
 * （`desktop/src/main.ts` 的 `applyLock`），浏览器里没有壳，调用被回落成空操作。
 */
import type { Phase } from './useSession'

/**
 * 该不该锁。
 *
 * - 锁：`login` / `waiting` / `inExam` / `submitting`（进了考场就不许退出去）
 * - 不锁：`home`（还没进考场，连不上时要能关窗叫老师）、`submitted` / `ended`（考完了，学生自己关）
 */
export function shouldLock(phase: Phase): boolean {
  return phase === 'login' || phase === 'waiting' || phase === 'inExam' || phase === 'submitting'
}
