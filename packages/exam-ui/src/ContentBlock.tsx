/**
 * 题面块渲染 —— 客户端与试卷编辑器共用。
 *
 * 编辑器里"预览学生看到的样子"，用的就是这里的组件；
 * 两边各写一份的话，迟早出现"编辑器里排版好好的、学生那边错位"。
 *
 * 这里只放**纯展示**：给定一个 ContentBlock，画出它。
 * 不碰作答状态、不碰运行状态、不发请求。
 */
import type { ContentBlock } from '@hust-exam/shared'
import './question.css'

export function ContentBlockView({ block }: { block: ContentBlock }) {
  if (block.kind === 'text') return <p className="wb-text">{renderInline(block.md)}</p>

  if (block.kind === 'code') {
    return (
      <pre className="wb-codeblock">
        <code>{block.source}</code>
        {block.readonly && <span className="wb-codeblock-tag">只读</span>}
      </pre>
    )
  }

  // 附件一期未实现，占位
  return <div className="wb-missing">[图片 {block.assetId}]</div>
}

/**
 * 极简行内标记：`code` 与 **粗体**，够用即可。
 *
 * 故意不做完整 Markdown —— 题面里需要的是"能标出代码词"，不是一套排版语言。
 * 支持得越少，老师越不会写出渲染不出来的东西。
 */
export function renderInline(md: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  const re = /(`[^`]+`|\*\*[^*]+\*\*)/g
  let last = 0
  let key = 0

  for (const m of md.matchAll(re)) {
    const idx = m.index ?? 0
    if (idx > last) nodes.push(md.slice(last, idx))
    const token = m[0]
    if (token.startsWith('`')) {
      nodes.push(
        <code key={key++} className="wb-inline-code">
          {token.slice(1, -1)}
        </code>,
      )
    } else {
      nodes.push(<strong key={key++}>{token.slice(2, -2)}</strong>)
    }
    last = idx + token.length
  }

  if (last < md.length) nodes.push(md.slice(last))
  return nodes
}
