/**
 * 题干文本框的右键菜单：「挖空」。
 *
 * 挖空是**纯排版**：把选区替换成固定占位符，不碰空数、不碰答案、不参与判分
 * （2026-11-22 定的）。替换走 `execCommand('insertText')`，所以浏览器原生的
 * Ctrl+Z 能撤回来——这一点在 Chromium 里实测过。
 *
 * 菜单由主进程用原生 Menu 弹（Electron 不给默认右键菜单）；浏览器形态没有桥，
 * 直接用浏览器自己的菜单（只是没有「挖空」这一项）。
 */
import { bridge } from './bridge'

/** 挖空的占位符（固定长度，不按选中文字长度生成） */
export const DIG_PLACEHOLDER = '____'

/** 右键落在这些东西上时，交给文本菜单，别抢去当卡片菜单 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.closest('input, textarea, select, [contenteditable="true"], .monaco-editor') !== null
}

export async function openTextMenu(
  event: React.MouseEvent<HTMLTextAreaElement>,
  canDig: boolean,
): Promise<void> {
  const api = bridge
  if (api === undefined) return

  event.preventDefault()
  event.stopPropagation()
  const element = event.currentTarget
  const start = element.selectionStart
  const end = element.selectionEnd

  const choice = await api.showTextMenu({ canDig: canDig && end > start })
  if (choice !== 'dig') return

  element.focus()
  element.setSelectionRange(start, end)
  const replaced = document.execCommand('insertText', false, DIG_PLACEHOLDER)
  if (replaced) return

  // 兜底：insertText 不被支持时直接改值（这条路径撤不回来，但至少功能还在）
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  if (setter === undefined) return
  setter.call(element, element.value.slice(0, start) + DIG_PLACEHOLDER + element.value.slice(end))
  element.dispatchEvent(new Event('input', { bubbles: true }))
}
