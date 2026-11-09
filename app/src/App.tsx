import { PROTOCOL_VERSION } from '@hust-exam/shared'

/**
 * 骨架页：只证明「前端能起来」。
 * 真正的界面在后续批次里按 workbench / exam / editor 分层长出来，
 * 这里刻意不放任何业务逻辑，避免骨架期就形成难以搬动的结构。
 */
export default function App() {
  return (
    <main className="boot">
      <h1>HUST C 语言上机考试 · 学生客户端</h1>
      <p className="tag">骨架阶段 · 尚未接入 Monaco 编辑器与引擎（协议 v{PROTOCOL_VERSION}）</p>
      <ol className="next">
        <li>工作台外壳：标签页 / 活动栏 / 状态栏 / F1 命令面板</li>
        <li>Monaco 编辑器：C 语法高亮 + VS Code 深色主题 + 快捷键</li>
        <li>引擎：编译 / 运行 / clangd 网关 + WebSocket 协议</li>
        <li>题型：编程题（含样例测试）→ 单选 / 填空</li>
      </ol>
    </main>
  )
}
