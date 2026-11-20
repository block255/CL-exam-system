/**
 * 把当前作答状态打成交卷包。
 *
 * 只负责**结构与哈希**，不负责上传：传输层由卷源（PaperSource）决定。
 * 结构对齐 notes/design/契约/提交格式.md。
 */
import type {
  AnswerValue,
  ExamPolicy,
  Paper,
  SourceFile,
  SubmissionPackage,
  SubmittedFile,
  SubQuestion,
} from '@hust-exam/shared'
import type { ExamState } from '../state/exam'
// 相对 import 带 `.ts`：`node --test` 里会被直接 import（类型剥离不补扩展名），
// 而 vite 打包时也认这种写法（tsconfig 开了 allowImportingTsExtensions）
import { auditEvents } from '../audit/audit.ts'
import { EDITION } from '../edition.ts'
import type { SubmissionContents } from './package'

/** 客户端版本，随提交上报 */
export const CLIENT_VERSION = '0.1.0'

/**
 * 文本的 sha256（小写十六进制）。
 *
 * 用 Web Crypto：浏览器与 Electron 渲染进程都自带，不引第三方库。
 * 注意它要求安全上下文（https 或 localhost）——开发期正是 localhost。
 */
export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export interface BuildSubmissionInput {
  paper: Paper
  /** 服务端在元信息里给的试卷哈希，原样带回 */
  paperSha256: string
  studentId: string
  name: string
  state: ExamState
  /** 进入考试页的时刻 */
  startedAt: string
  reason: 'manual' | 'timeup'
  /** 合并后的完整策略（事后复盘"当时允许什么"） */
  policy: ExamPolicy
  /**
   * debug 版这一场真用过的覆盖。**没有就不写进包里**——那一份 `policySnapshot`
   * 才等于那台机器的真实策略（ADR-041）。
   */
  debugOverride?: { policy: boolean; unlocked: boolean }
  /** 便于测试注入；缺省用当前时间 */
  now?: Date
}

function bytesOf(text: string): number {
  return new TextEncoder().encode(text).length
}

/** 题目自带的文件角色表：readonly 的要原样带回去 */
function rolesOf(sub: SubQuestion): Record<string, 'editable' | 'readonly'> {
  const out: Record<string, 'editable' | 'readonly'> = {}
  if (sub.answer.kind !== 'code') return out
  for (const f of sub.answer.files as SourceFile[]) {
    out[f.path] = f.role === 'readonly' ? 'readonly' : 'editable'
  }
  return out
}

async function codeValueOf(
  sub: SubQuestion,
  files: Record<string, string>,
): Promise<Extract<AnswerValue, { kind: 'code' }>> {
  const spec = sub.answer
  if (spec.kind !== 'code') throw new Error(`小问 ${sub.id} 不是代码题`)
  const roles = rolesOf(sub)

  // 提交整目录：学生新建的文件也在里面（判题环境需要它们才能编译）
  const paths = Object.keys(files).sort()
  const submitted: SubmittedFile[] = []
  for (const path of paths) {
    const content = files[path] ?? ''
    submitted.push({
      path,
      sha256: await sha256Hex(content),
      size: bytesOf(content),
      role: roles[path] ?? 'editable',
    })
  }

  return {
    kind: 'code',
    language: spec.language,
    entryFile: spec.entryFile,
    files: submitted,
  }
}

export interface BuiltSubmission {
  pkg: SubmissionPackage
  /** 各小问的文件内容，打包 zip 时直接用 */
  contents: SubmissionContents
}

export async function buildSubmission(input: BuildSubmissionInput): Promise<BuiltSubmission> {
  const { paper, paperSha256, studentId, name, state, startedAt, reason, policy } = input
  const now = input.now ?? new Date()

  const answers: Record<string, AnswerValue> = {}
  const contents: SubmissionContents = {}

  for (const section of paper.sections) {
    for (const question of section.questions) {
      for (const sub of question.subs) {
        // 抽屉（`submit: false`）：草稿不属于作答，不进包、也不产生答案项
        if (sub.submit === false) continue
        switch (sub.answer.kind) {
          case 'choice':
            answers[sub.id] = { kind: 'choice', value: state.choiceAnswers[sub.id] ?? [] }
            break
          case 'blank': {
            const filled = state.blankAnswers[sub.id] ?? []
            // 长度必须等于空数：没填的补空串，多出来的截掉
            const value = Array.from({ length: sub.answer.blanks }, (_, i) => filled[i] ?? '')
            answers[sub.id] = { kind: 'blank', value }
            break
          }
          case 'code': {
            const files = state.codeFiles[sub.id] ?? {}
            answers[sub.id] = await codeValueOf(sub, files)
            contents[sub.id] = { ...files }
            break
          }
        }
      }
    }
  }

  const pkg: SubmissionPackage = {
    schema: 1,
    contract: 'submission',
    examId: paper.examId,
    paperSha256,
    studentId,
    name,
    submissionId: crypto.randomUUID(),
    startedAt,
    submittedAt: now.toISOString(),
    reason,
    // 哪个版本交的：分发版也照写（`release`），判题侧才不用猜
    edition: EDITION,
    client: {
      version: CLIENT_VERSION,
      platform: typeof navigator === 'undefined' ? 'unknown' : (navigator.platform || 'unknown'),
      engine: '0.2.0',
      // 构建时刻（vite define 注入）：一眼看出交卷的是不是旧包
      buildAt: typeof __BUILD_AT__ === 'string' ? __BUILD_AT__ : 'unknown',
    },
    policySnapshot: policy,
    // 审计事件：区段锁定、被拦下的操作、降级——事后核对用（契约里本来就是可选字段）
    events: auditEvents(),
    answers,
  }

  // 只在真用过时写：这个字段的存在本身就是"这份卷的策略不可当环境证据"的标记
  if (input.debugOverride !== undefined) pkg.debugOverride = input.debugOverride

  return { pkg, contents }
}
