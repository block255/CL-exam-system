/**
 * 快捷键的**单一数据源**：注册键位与「快捷键表」都读这一份。
 *
 * 别在组件里另写一份键位字面量——那样表和实际行为迟早会分叉。
 * `external: true` 表示由 Monaco 自己处理（我们只负责列出来）。
 */

export type ShortcutGroup = 'editor' | 'run' | 'debug' | 'panel'

export interface ShortcutSpec {
  id: string
  /** 显示用键位（多个用 ` / ` 分隔） */
  keys: string
  group: ShortcutGroup
  desc: string
  /** 由 Monaco 处理，不在窗口层注册 */
  external?: boolean
}

export const GROUPS: Record<ShortcutGroup, string> = {
  editor: '编辑器内（沿用 VS Code 默认，只列常用的）',
  run: '运行',
  debug: '调试',
  panel: '面板与帮助',
}

export const SHORTCUTS: ShortcutSpec[] = [
  { id: 'save', keys: 'Ctrl+S', group: 'editor', desc: '保存', external: true },
  { id: 'undo', keys: 'Ctrl+Z / Ctrl+Y', group: 'editor', desc: '撤销 / 重做', external: true },
  { id: 'find', keys: 'Ctrl+F', group: 'editor', desc: '查找', external: true },
  { id: 'comment', keys: 'Ctrl+/', group: 'editor', desc: '注释 / 取消注释当前行', external: true },
  { id: 'move-line', keys: 'Alt+↑ / Alt+↓', group: 'editor', desc: '上移 / 下移当前行', external: true },
  { id: 'copy-line', keys: 'Shift+Alt+↓', group: 'editor', desc: '向下复制当前行', external: true },
  { id: 'select-next', keys: 'Ctrl+D', group: 'editor', desc: '选中下一个相同词', external: true },
  { id: 'indent', keys: 'Tab / Shift+Tab', group: 'editor', desc: '缩进 / 反缩进（支持多行）', external: true },

  { id: 'run-custom', keys: 'Ctrl+Alt+N', group: 'run', desc: '运行测试（自定义）→ 切到「终端」' },
  { id: 'run-preset', keys: '—', group: 'run', desc: '运行测试（预设）→ 切到「测试用例」· 仅按钮' },

  { id: 'debug-start', keys: 'F5', group: 'debug', desc: '开始调试 / 继续' },
  { id: 'debug-stop', keys: 'Shift+F5', group: 'debug', desc: '停止调试' },
  { id: 'debug-breakpoint', keys: 'F9', group: 'debug', desc: '当前行切换断点（也可点编辑器左侧灰槽）' },
  { id: 'debug-next', keys: 'F10', group: 'debug', desc: '单步跳过' },
  { id: 'debug-stepin', keys: 'F11', group: 'debug', desc: '单步进入' },
  { id: 'debug-stepout', keys: 'Shift+F11', group: 'debug', desc: '单步跳出' },

  { id: 'toggle-panel', keys: 'Ctrl+`', group: 'panel', desc: '展开 / 收起底部面板' },
  { id: 'help', keys: 'F1', group: 'panel', desc: '打开本列表' },
  { id: 'stdin-history', keys: '↑ / ↓', group: 'panel', desc: '（终端输入框内）上一条 / 下一条输入' },
]

/** 本应用注册的全局键位（其余交给 Monaco） */
export const GLOBAL_SHORTCUTS = SHORTCUTS.filter((spec) => spec.external !== true && spec.keys !== '—')
