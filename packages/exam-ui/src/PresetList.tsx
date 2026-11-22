/**
 * 展示用例（试卷里的 `presets`）：学生看得到、也跑得到。
 *
 * 放在题面卡片里而不是只放底部面板：做题时"样例长什么样"属于题面信息，
 * 现在的做法是学生得先跑一次才看得到期望输出。
 */
import type { PresetCase } from '@hust-exam/shared'

export function PresetList({ presets }: { presets: readonly PresetCase[] }) {
  return (
    <details className="wb-presets" open>
      <summary className="wb-presets-head">展示用例（{presets.length} 条）</summary>
      {presets.map((preset, index) => (
        <div className="wb-preset" key={`${preset.name}-${index}`}>
          <div className="wb-preset-name">
            <span>
              {index + 1}. {preset.name}
            </span>
            {preset.expect === 'no-crash' ? <span className="wb-preset-tag">只要求不崩溃</span> : null}
          </div>
          <div className="wb-preset-row">
            <span className="wb-preset-label">输入</span>
            <pre className="wb-preset-pre">{preset.stdin === '' ? '（无）' : preset.stdin}</pre>
          </div>
          <div className="wb-preset-row">
            <span className="wb-preset-label">期望</span>
            <pre className="wb-preset-pre">
              {preset.expect === 'no-crash'
                ? '（不比对输出，程序不崩就算过）'
                : preset.expectedStdout === ''
                  ? '（无输出）'
                  : preset.expectedStdout}
            </pre>
          </div>
        </div>
      ))}
    </details>
  )
}
