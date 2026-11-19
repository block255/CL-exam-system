/**
 * 页面兜底：任何一屏渲染崩了，**都不许留白屏**。
 *
 * 为什么必须有：考试现场白屏比报错难处理得多——学生会以为死机，监考老师也不知道
 * 该说什么。这里至少把"出错了"和她能做的事摆在屏幕上，技术细节收在展开块里。
 *
 * 只包页面那一层：壳的状态条（ShellBanner）与调试面板不包——它们自己出错时
 * 让外层处理，别一起消失。
 */
import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
}

export default class Boundary extends Component<Props, State> {
  override state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // 落一条到控制台：开发者能拿到组件栈，学生看不到
    console.error('[ui] 渲染崩了', error, info.componentStack)
  }

  override render(): ReactNode {
    const { error } = this.state
    if (error === null) return this.props.children
    return (
      <div className="pg-center">
        <div className="pg-card pg-narrow">
          <h1 className="pg-brand">界面出错了</h1>
          <p className="pg-hint">请举手找监考老师，并把下面这段发给他。</p>
          <p className="pg-hint">{error.message}</p>
          <details className="pg-foot">
            <summary>技术细节</summary>
            <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: 11 }}>
              {(error.stack ?? '').slice(0, 2000)}
            </pre>
          </details>
          <button type="button" className="pg-btn" onClick={() => window.location.reload()}>
            重新加载
          </button>
        </div>
      </div>
    )
  }
}
