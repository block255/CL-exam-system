/**
 * 生效策略：**内置默认 < 试卷级 < 题目级 < 本地调试覆盖**（逐字段覆盖），
 * 合并完再按"只往关收敛"归一（[`契约/试卷格式.md`](../../../notes/design/契约/试卷格式.md) §5.1）。
 *
 * 这一层只做"算"，不做"拦"：需要拦的地方读 `policy.xxx` 自己判断，
 * 并把被拦下的动作记一条审计（`policy-blocked`）。
 *
 * 没有 JSX，所以是 `.ts` —— 测试直接 import 它（Node 的类型擦除不认 `.tsx`）。
 */
import { createContext, useContext } from 'react'
import {
  DEFAULT_POLICY,
  POLICY_FIELDS,
  mergePolicy,
  normalizePolicy,
  type ExamPolicy,
  type Paper,
  type PolicyField,
  type Question,
} from '@hust-exam/shared'

/** "最终值来自哪一层" */
export type PolicySourceLabel = '默认' | '试卷' | '题目' | '本地'

export interface PolicyView {
  policy: ExamPolicy
  /** 每个字段最终值来自哪一层；debug 面板要显示它 */
  sources: Record<PolicyField, PolicySourceLabel>
}

function emptySources(): Record<PolicyField, PolicySourceLabel> {
  const out = {} as Record<PolicyField, PolicySourceLabel>
  for (const field of POLICY_FIELDS) out[field] = '默认'
  return out
}

/**
 * 算生效策略。`paper` 可以是 `null`：登录页还没拿到卷时，调试面板照样要能开
 * （那里的策略只有"内置默认 + 本地覆盖"两层）。
 */
export function policyOf(
  paper: Paper | null,
  question: Question | null,
  override?: Partial<ExamPolicy>,
): PolicyView {
  const layers: Array<[PolicySourceLabel, Partial<ExamPolicy> | undefined]> = [
    ['试卷', paper?.policy],
    ['题目', question?.policy],
    ['本地', override],
  ]

  const sources = emptySources()
  for (const [label, layer] of layers) {
    if (layer === undefined) continue
    for (const field of POLICY_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(layer, field)) sources[field] = label
    }
  }

  return {
    policy: normalizePolicy(mergePolicy(DEFAULT_POLICY, paper?.policy, question?.policy, override)),
    sources,
  }
}

const FALLBACK: PolicyView = { policy: DEFAULT_POLICY, sources: emptySources() }

export const PolicyContext = createContext<PolicyView>(FALLBACK)

/** 组件里读生效策略（工作台统一注入，别各处自己 merge） */
export function usePolicy(): PolicyView {
  return useContext(PolicyContext)
}
