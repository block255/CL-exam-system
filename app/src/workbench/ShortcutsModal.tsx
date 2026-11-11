/** 快捷键表（模态）。内容全部来自 shortcuts.ts，这里只负责排版。 */
import { GROUPS, SHORTCUTS, type ShortcutGroup } from '../shortcuts'

const GROUP_ORDER: ShortcutGroup[] = ['editor', 'run', 'panel']

export interface ShortcutsModalProps {
  onClose: () => void
}

export default function ShortcutsModal({ onClose }: ShortcutsModalProps) {
  return (
    <div className="wb-modal-mask" onClick={onClose}>
      <div className="wb-modal wb-keys" onClick={(e) => e.stopPropagation()}>
        <div className="wb-modal-title">
          键盘快捷键
          <button type="button" className="wb-keys-close" onClick={onClose} title="关闭（Esc）">
            ×
          </button>
        </div>

        <div className="wb-keys-body">
          {GROUP_ORDER.map((group) => (
            <section key={group} className="wb-keys-group">
              <div className="wb-keys-group-title">{GROUPS[group]}</div>
              {SHORTCUTS.filter((spec) => spec.group === group).map((spec) => (
                <div key={spec.id} className="wb-keys-row">
                  <kbd className="wb-keys-key">{spec.keys}</kbd>
                  <span className="wb-keys-desc">{spec.desc}</span>
                </div>
              ))}
            </section>
          ))}
        </div>

        <p className="wb-modal-note">
          答题操作（切题、选项、标记）用鼠标；编辑器内其余键位与 VS Code 一致，这里只列常用的。
        </p>
      </div>
    </div>
  )
}
