/**
 * 交卷中（**独立一屏**，不是盖在答题页上的遮罩）。
 *
 * 2026-11-16 定：人一进这一屏就**不在答题界面**了 —— "还能不能改答案"这个问题自然消失，
 * 不用再单独去禁用编辑器、拦快捷键。卷子在这一刻已经从内存打完包（见 `useSession.submit`），
 * 错峰等待期间改什么都不作数。
 *
 * 这一屏**没有任何按钮**：要不要重试由程序决定，学生只能看着 + 举手。
 * 文案对应 `SubmitProgress.stage`，见 `客户端/流程与状态.md` §6.2/6.3/6.4。
 * 服务真的没了（连续 30 秒连不上）会**自动回首页**，不在这里留按钮。
 */
import type { Session, SubmitProgress } from '../session/useSession'

interface Copy {
  /** 主文案下面那行小字 */
  hint: string
  /** 底部提示 */
  foot: string
}

function copyOf(progress: SubmitProgress | null): Copy {
  if (progress === null) return { hint: '正在整理答卷……', foot: '请不要关闭窗口。' }
  switch (progress.stage) {
    case 'packing':
      return { hint: '正在整理答卷……', foot: '请不要关闭窗口。' }
    case 'waiting':
      return {
        hint: `正在交卷，${progress.waitSec} 秒内自动上传……`,
        foot: '为避免全班同时交卷把服务器压住，上传会错开几秒。请不要关闭窗口。',
      }
    case 'uploading':
      return {
        hint: `正在上传答卷……${progress.attempt > 1 ? `（第 ${progress.attempt} 次）` : ''}`,
        foot: '请不要关闭窗口。',
      }
    case 'retrying':
      return {
        hint: `已经保存在本机，正在重试……（第 ${progress.attempt} 次，${progress.retrySec} 秒后再试）`,
        foot: '网络抖一下很常见，不用你操作，程序会自己重试。请不要关闭窗口。',
      }
    case 'stuck':
      return {
        hint: '一直没交上，请举手找监考老师。',
        foot: '答卷已经保存在本机，你也不用再操作；程序会继续重试。请不要关闭窗口。',
      }
    case 'offline':
      return {
        hint: '连不上服务端，稍后会自动回到首页……',
        foot: '答卷已经保存在本机。如果监考老师还在，请举手告诉他。',
      }
  }
}

export default function SubmittingPage({ session }: { session: Session }) {
  const progress = session.state.submitProgress
  const copy = copyOf(progress)

  return (
    <div className="pg-center">
      <div className="pg-card pg-narrow">
        <h1 className="pg-brand">正在交卷</h1>
        <p className="pg-hint">{copy.hint}</p>

        {progress !== null && progress.detail !== null && progress.stage !== 'uploading' ? (
          <dl className="pg-facts">
            <div>
              <dt>上次失败</dt>
              <dd>{progress.detail}</dd>
            </div>
          </dl>
        ) : null}

        <p className="pg-foot">{copy.foot}</p>
      </div>
    </div>
  )
}
