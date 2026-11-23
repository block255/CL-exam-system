/** 学生行右键菜单：单人重判 / 手动改总分。 */
import { useEffect, type JSX } from 'react'
import type { StudentResult } from '@hust-exam/shared'
import type { GradePhase } from './bridge'
import { studentMenuAvailability } from './menu'

const MENU_WIDTH = 208
const MENU_HEIGHT = 108

export function StudentMenu(props: {
  student: StudentResult
  phase: GradePhase
  x: number
  y: number
  onClose: () => void
  onRegrade: () => void
  onManualTotal: () => void
}): JSX.Element {
  const actions = studentMenuAvailability(props.phase, props.student.status)

  useEffect(() => {
    const close = (): void => props.onClose()
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') props.onClose()
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [props.onClose])

  const left = Math.max(8, Math.min(props.x, window.innerWidth - MENU_WIDTH - 8))
  const top = Math.max(8, Math.min(props.y, window.innerHeight - MENU_HEIGHT - 8))

  return (
    <div
      className="row-menu"
      style={{ left, top }}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="row-menu-head">
        {props.student.studentId} {props.student.name}
      </div>
      <button
        type="button"
        disabled={!actions.regrade.enabled}
        title={actions.regrade.reason}
        onClick={props.onRegrade}
      >
        重新批改这个学生…
      </button>
      <button
        type="button"
        disabled={!actions.manualTotal.enabled}
        title={actions.manualTotal.reason}
        onClick={props.onManualTotal}
      >
        手动改总分…
      </button>
    </div>
  )
}
