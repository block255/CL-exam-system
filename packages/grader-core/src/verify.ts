/**
 * 配对与答案自身的校验（纯函数）。
 *
 * 判据见 `notes/design/判题器/判题流程.md` §2 与 `notes/design/契约/答案格式.md` §6。
 * 这里只做"内部一致性 + 与批次包的配对"；题面与提交的对照由判题器在别处做。
 */
import {
  SCHEMA,
  isSingleSegmentPath,
  type AnswerFile,
  type AnswerKey,
  type BatchMeta,
} from '@hust-exam/shared'

export interface PairCheck {
  id: 'format' | 'paper' | 'examId'
  label: string
  ok: boolean
  detail?: string
}

export interface PairingResult {
  ok: boolean
  errors: string[]
  /** 配对页的三行 ✓/✗（格式与 schema / 试卷哈希 / examId） */
  checks: PairCheck[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== ''
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** 校验答案自身是否合法；返回空数组 = 合法。 */
export function validateAnswer(answer: AnswerFile): string[] {
  const errors: string[] = []
  if (answer.contract !== 'answer') errors.push(`contract 应为 answer，实际是 ${String(answer.contract)}`)
  if (answer.schema !== SCHEMA.answer) errors.push(`不认识的 answer.schema：${String(answer.schema)}`)
  if (!isNonEmptyString(answer.examId)) errors.push('answer.examId 是空的')
  if (!isNonEmptyString(answer.paperSha256)) errors.push('answer.paperSha256 是空的')
  if (!isRecord(answer.subs) || Object.keys(answer.subs).length === 0) {
    errors.push('answer.subs 是空的')
    return errors
  }

  for (const [subId, key] of Object.entries(answer.subs)) {
    errors.push(...validateSub(subId, key))
  }
  return errors
}

function validateSub(subId: string, key: AnswerKey): string[] {
  const errors: string[] = []
  const where = `subs.${subId}`
  if (key === undefined || key === null) return [`${where} 是空的`]
  if (!isNonEmptyString(key.questionId)) errors.push(`${where}.questionId 是空的`)
  if (!isNonNegativeNumber(key.max)) errors.push(`${where}.max 不是非负数`)

  if (key.kind === 'choice') {
    if (!Array.isArray(key.correct) || key.correct.length === 0) {
      errors.push(`${where}.correct 是空的`)
    } else if (!key.correct.every((index) => Number.isInteger(index) && index >= 0)) {
      errors.push(`${where}.correct 里有非法下标`)
    }
    return errors
  }

  if (key.kind === 'blank') {
    if (!Array.isArray(key.blanks) || key.blanks.length === 0) {
      errors.push(`${where}.blanks 是空的`)
      return errors
    }
    let definedSum = 0
    let undefinedCount = 0
    for (const [index, blank] of key.blanks.entries()) {
      if (!isNonEmptyString(blank.answer)) errors.push(`${where}.blanks[${index}].answer 是空的`)
      if (blank.score === undefined) {
        undefinedCount += 1
      } else if (!isNonNegativeNumber(blank.score)) {
        errors.push(`${where}.blanks[${index}].score 不是非负数`)
      } else {
        definedSum += blank.score
      }
    }
    if (undefinedCount === 0 && Math.abs(definedSum - key.max) > 0.005) {
      errors.push(`${where} 的 blanks[].score 之和（${definedSum}）不等于 max（${key.max}）`)
    }
    if (definedSum > key.max + 0.005) {
      errors.push(`${where} 的 blanks[].score 之和超过 max`)
    }
    return errors
  }

  if (key.kind === 'code') {
    if (!isNonEmptyString(key.language)) errors.push(`${where}.language 是空的`)
    if (!isNonEmptyString(key.entryFile)) errors.push(`${where}.entryFile 是空的`)
    if (!Array.isArray(key.cases) || key.cases.length === 0) {
      errors.push(`${where}.cases 是空的`)
    } else {
      const names = new Set<string>()
      let sum = 0
      for (const [index, item] of key.cases.entries()) {
        if (!isNonEmptyString(item.name)) errors.push(`${where}.cases[${index}].name 是空的`)
        if (names.has(item.name)) errors.push(`${where}.cases 里重名：${item.name}`)
        names.add(item.name)
        if (!isNonNegativeNumber(item.score)) {
          errors.push(`${where}.cases[${index}].score 不是非负数`)
        } else {
          sum += item.score
        }
      }
      if (Math.abs(sum - key.max) > 0.005) {
        errors.push(`${where} 的 cases[].score 之和（${sum}）不等于 max（${key.max}）`)
      }
    }
    if (key.readonlyFiles !== undefined) {
      const seen = new Set<string>()
      for (const [index, file] of key.readonlyFiles.entries()) {
        if (!isSingleSegmentPath(file.path)) errors.push(`${where}.readonlyFiles[${index}].path 不是单段文件名`)
        const lower = file.path.toLowerCase()
        if (seen.has(lower)) errors.push(`${where}.readonlyFiles 里有重复文件：${file.path}`)
        seen.add(lower)
      }
    }
    return errors
  }

  errors.push(`${where}.kind 不认识：${String((key as { kind?: unknown }).kind)}`)
  return errors
}

/**
 * 配对：批次包 + 答案。
 *
 * `paperBytesSha256` 由调用方对**批次包里的 `paper.json` 字节**算好；
 * 这里不比文件内容，只比三方哈希与 examId。
 */
export function checkPairing(input: {
  meta: BatchMeta
  answer: AnswerFile
  paperBytesSha256: string
}): PairingResult {
  const { meta, answer, paperBytesSha256 } = input
  const errors: string[] = []

  if (meta.contract !== 'batch') errors.push(`批次包 contract 应为 batch，实际是 ${String(meta.contract)}`)
  if (meta.schema !== SCHEMA.batch) errors.push(`不认识的 batch.schema：${String(meta.schema)}`)
  if (!isNonEmptyString(meta.batchId)) errors.push('meta.batchId 是空的')
  if (!isNonEmptyString(meta.examId)) errors.push('meta.examId 是空的')
  if (!isNonEmptyString(meta.paperSha256)) errors.push('meta.paperSha256 是空的')

  if (meta.paperSha256 !== paperBytesSha256) {
    errors.push(`批次包里的 paper.json 哈希（${paperBytesSha256.slice(0, 8)}…）与 meta.paperSha256（${meta.paperSha256.slice(0, 8)}…）不一致`)
  }
  if (answer.paperSha256 !== meta.paperSha256) {
    errors.push(`答案的 paperSha256（${answer.paperSha256.slice(0, 8)}…）与批次包（${meta.paperSha256.slice(0, 8)}…）不一致`)
  }
  if (answer.examId !== meta.examId) {
    errors.push(`答案的 examId（${answer.examId}）与批次包（${meta.examId}）不一致`)
  }

  const answerErrors = validateAnswer(answer)
  errors.push(...answerErrors)
  const formatOk =
    meta.contract === 'batch' &&
    meta.schema === SCHEMA.batch &&
    isNonEmptyString(meta.batchId) &&
    isNonEmptyString(meta.examId) &&
    isNonEmptyString(meta.paperSha256) &&
    answer.contract === 'answer' &&
    answer.schema === SCHEMA.answer &&
    isNonEmptyString(answer.examId) &&
    isNonEmptyString(answer.paperSha256) &&
    isRecord(answer.subs) &&
    Object.keys(answer.subs).length > 0 &&
    answerErrors.length === 0
  const paperOk = meta.paperSha256 === paperBytesSha256 && answer.paperSha256 === meta.paperSha256
  const examOk = answer.examId === meta.examId
  const checks: PairCheck[] = [
    {
      id: 'format',
      label: '格式与 schema',
      ok: formatOk,
      detail: formatOk ? '批次包、答案、答案小问都合法' : (answerErrors[0] ?? errors[0] ?? '字段不合法'),
    },
    {
      id: 'paper',
      label: '试卷哈希',
      ok: paperOk,
      detail: paperOk
        ? `批次 ${meta.paperSha256.slice(0, 8)}… · 答案 ${answer.paperSha256.slice(0, 8)}…`
        : `批次 ${meta.paperSha256.slice(0, 8)}… / 答案 ${answer.paperSha256.slice(0, 8)}… 对不上`,
    },
    {
      id: 'examId',
      label: 'examId',
      ok: examOk,
      detail: examOk ? meta.examId : `批次 ${meta.examId} / 答案 ${answer.examId}`,
    },
  ]
  return { ok: errors.length === 0, errors, checks }
}
