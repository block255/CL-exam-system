/**
 * 草稿文件（`.examdraft.json`）的序列化与解析。
 *
 * 草稿是编辑器的**私有**格式：题面 + 答案 + 用例（含未填）+ 参考解 + 手动分 +
 * 交付记录都在一个文件里；导出时才拆成 paper + answer（`build.ts`）。
 *
 * 两条口径（见 `notes/design/试卷编辑器/产物与校验.md` §8 / §9）：
 * - `savedAt` 是**这次写盘的时刻**：`serializeDraft` 每次盖新戳，不从内存对象取；
 * - 未知字段忽略、载入后只保留模型认识的字段；缺的 `policy` 按编辑器默认补齐。
 */
import { POLICY_FIELDS, type BlankNormalize, type ContentBlock, type ExamPolicy } from '@hust-exam/shared'
import type { Issue } from './check.ts'
import { DEFAULT_DURATION_MIN, EDITOR_DEFAULT_POLICY, defaultEntryFile } from './defaults.ts'
import { serialize } from './json.ts'
import type {
  Delivery,
  DraftCase,
  DraftCodeSpec,
  DraftFile,
  DraftKey,
  DraftQuestion,
  DraftReference,
  DraftSection,
  DraftSpec,
  DraftSub,
  PaperDraft,
} from './types.ts'

export const DRAFT_CONTRACT = 'draft'
/**
 * 草稿版本。
 *
 * v2：填空每空一个答案 + 每空分（v1 的 `accept: string[]` 已废弃）。
 * 旧草稿**不做迁移**：编辑器直接拒绝，让老师重建（2026-11-22 定的）。
 */
export const DRAFT_VERSION = 2

/** 认识但已不再支持的旧版本：给出"请重建"的明确提示。 */
const DEPRECATED_VERSIONS = new Set<number>([1])

export interface SerializeDraftOptions {
  /** 写盘时刻；缺省用当前时间 */
  now?: Date
}

/**
 * 草稿 → 文本。
 *
 * 键序按草稿对象的插入顺序（同样内容的草稿、同一时刻 → 同字节）；
 * `savedAt` 总是写 `options.now`，内存里的旧值不参与。
 */
export function serializeDraft(draft: PaperDraft, options: SerializeDraftOptions = {}): string {
  const savedAt = (options.now ?? new Date()).toISOString()
  // version / savedAt 必须写在这两个位置：先从草稿里摘掉，再按固定顺序拼回去。
  const body: Record<string, unknown> = { ...draft }
  delete body.version
  delete body.savedAt
  return serialize({ version: DRAFT_VERSION, contract: DRAFT_CONTRACT, ...body, savedAt })
}

export interface DraftReadOk {
  ok: true
  draft: PaperDraft
}

export interface DraftReadFail {
  ok: false
  issues: Issue[]
}

export type DraftReadResult = DraftReadOk | DraftReadFail

/**
 * 文本 → 草稿。
 *
 * 失败时返回**一次列全**的问题（不抛异常）：坏 JSON、`contract` 不是 `draft`、
 * 版本比当前新、结构/类型不对。语义问题（空标题、分数不配）不在这里拦——
 * 那是 `checkDraft` 的活，编辑中的草稿本来就允许不完整。
 */
export function parseDraft(text: string): DraftReadResult {
  const issues: Issue[] = []

  const raw = parseJson(text, issues)
  if (raw === undefined) return { ok: false, issues }

  const file = migrate(raw, issues)
  if (file === undefined) return { ok: false, issues }

  lintDraftFile(file, issues)
  if (issues.length > 0) return { ok: false, issues }

  return { ok: true, draft: toDraft(file) }
}

// ── 解析：JSON 与版本 ───────────────────────────────────

function parseJson(text: string, issues: Issue[]): Record<string, unknown> | undefined {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch (error) {
    issues.push({ path: '', message: `不是合法 JSON：${error instanceof Error ? error.message : String(error)}` })
    return undefined
  }
  if (!isObject(value)) {
    issues.push({ path: '', message: '顶层必须是对象' })
    return undefined
  }
  return value
}

/** 旧版本 → 当前版本的迁移。目前只有 version 1，表是空的。 */
const MIGRATIONS: Record<number, (raw: Record<string, unknown>) => Record<string, unknown>> = {}

function migrate(
  raw: Record<string, unknown>,
  issues: Issue[],
): Record<string, unknown> | undefined {
  if (raw.contract !== DRAFT_CONTRACT) {
    issues.push({ path: 'contract', message: `不是草稿文件（contract: ${String(raw.contract)}）` })
    return undefined
  }
  const version = raw.version
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    issues.push({ path: 'version', message: '缺少版本号或不是整数' })
    return undefined
  }
  if (version > DRAFT_VERSION) {
    issues.push({
      path: 'version',
      message: `草稿版本 ${version} 比当前编辑器新，请用更新版本的编辑器打开`,
    })
    return undefined
  }
  if (version === DRAFT_VERSION) return raw
  if (DEPRECATED_VERSIONS.has(version)) {
    issues.push({
      path: 'version',
      message: `草稿版本 ${version} 已不再支持（填空题的答案格式变了），请新建试卷重做`,
    })
    return undefined
  }
  const migration = MIGRATIONS[version]
  if (migration === undefined) {
    issues.push({ path: 'version', message: `不认识的草稿版本 ${version}` })
    return undefined
  }
  return migration(raw)
}

// ── 结构校验（只查类型与形状，不查业务语义） ─────────────

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function joinPath(path: string, key: string): string {
  return path === '' ? key : `${path}.${key}`
}

function objectAt(
  parent: Record<string, unknown>,
  key: string,
  path: string,
  issues: Issue[],
): Record<string, unknown> | undefined {
  const value = parent[key]
  if (value === undefined) return undefined
  if (!isObject(value)) {
    issues.push({ path: joinPath(path, key), message: '应为对象' })
    return undefined
  }
  return value
}

function arrayAt(
  parent: Record<string, unknown>,
  key: string,
  path: string,
  issues: Issue[],
): unknown[] | undefined {
  const value = parent[key]
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    issues.push({ path: joinPath(path, key), message: '应为数组' })
    return undefined
  }
  return value
}

interface StringOptions {
  required?: boolean
  nonEmpty?: boolean
}

function stringAt(
  parent: Record<string, unknown>,
  key: string,
  path: string,
  issues: Issue[],
  options: StringOptions = {},
): string | undefined {
  const at = joinPath(path, key)
  const value = parent[key]
  if (value === undefined) {
    if (options.required === true) issues.push({ path: at, message: '缺少该字段' })
    return undefined
  }
  if (typeof value !== 'string') {
    issues.push({ path: at, message: '应为字符串' })
    return undefined
  }
  if (options.nonEmpty === true && value === '') issues.push({ path: at, message: '不能为空' })
  return value
}

function intAt(
  parent: Record<string, unknown>,
  key: string,
  path: string,
  issues: Issue[],
  min?: number,
): number | undefined {
  const at = joinPath(path, key)
  const value = parent[key]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || (min !== undefined && value < min)) {
    issues.push({
      path: at,
      message: min === undefined ? '应为整数' : `应是不小于 ${min} 的整数`,
    })
    return undefined
  }
  return value
}

function boolAt(
  parent: Record<string, unknown>,
  key: string,
  path: string,
  issues: Issue[],
): boolean | undefined {
  const value = parent[key]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') {
    issues.push({ path: joinPath(path, key), message: '应为布尔' })
    return undefined
  }
  return value
}

function stringArrayAt(
  parent: Record<string, unknown>,
  key: string,
  path: string,
  issues: Issue[],
): string[] | undefined {
  const value = parent[key]
  if (value === undefined) return undefined
  const at = joinPath(path, key)
  if (!Array.isArray(value)) {
    issues.push({ path: at, message: '应为字符串数组' })
    return undefined
  }
  value.forEach((item, index) => {
    if (typeof item !== 'string') issues.push({ path: `${at}[${index}]`, message: '应为字符串' })
  })
  return value as string[]
}

function numberArrayAt(
  parent: Record<string, unknown>,
  key: string,
  path: string,
  issues: Issue[],
): number[] | undefined {
  const value = parent[key]
  if (value === undefined) return undefined
  const at = joinPath(path, key)
  if (!Array.isArray(value)) {
    issues.push({ path: at, message: '应为整数数组' })
    return undefined
  }
  value.forEach((item, index) => {
    if (typeof item !== 'number' || !Number.isInteger(item)) {
      issues.push({ path: `${at}[${index}]`, message: '应为整数' })
    }
  })
  return value as number[]
}

function lintPolicy(value: unknown, path: string, issues: Issue[]): void {
  if (value === undefined) return
  if (!isObject(value)) {
    issues.push({ path, message: '应为对象' })
    return
  }
  for (const field of POLICY_FIELDS) {
    const item = value[field]
    if (item === undefined) continue
    const at = joinPath(path, field)
    if (field === 'languages') {
      stringArrayAt(value, field, path, issues)
      continue
    }
    if (field === 'diagnostics') {
      if (item !== 'all' && item !== 'none') issues.push({ path: at, message: '只能是 all 或 none' })
      continue
    }
    if (field === 'diff') {
      if (item !== 'detail' && item !== 'verdict') issues.push({ path: at, message: '只能是 detail 或 verdict' })
      continue
    }
    if (typeof item !== 'boolean') issues.push({ path: at, message: '应为布尔' })
  }
}

function lintContent(value: unknown, path: string, issues: Issue[]): void {
  if (value === undefined) return
  if (!Array.isArray(value)) {
    issues.push({ path, message: '应为数组' })
    return
  }
  value.forEach((item, index) => {
    const at = `${path}[${index}]`
    if (!isObject(item)) {
      issues.push({ path: at, message: '应为对象' })
      return
    }
    if (item.kind === 'text') {
      stringAt(item, 'md', at, issues, { required: true })
      return
    }
    if (item.kind === 'code') {
      stringAt(item, 'language', at, issues, { required: true })
      stringAt(item, 'source', at, issues, { required: true })
      boolAt(item, 'readonly', at, issues)
      return
    }
    if (item.kind === 'image') {
      stringAt(item, 'assetId', at, issues, { required: true })
      stringAt(item, 'alt', at, issues)
      return
    }
    issues.push({ path: at, message: `不认识的题面块：${String(item.kind)}` })
  })
}

function lintFileItem(value: unknown, path: string, issues: Issue[]): void {
  if (!isObject(value)) {
    issues.push({ path, message: '应为对象' })
    return
  }
  stringAt(value, 'path', path, issues, { required: true, nonEmpty: true })
  stringAt(value, 'content', path, issues)
  const role = value.role
  if (role !== undefined && role !== 'editable' && role !== 'readonly') {
    issues.push({ path: joinPath(path, 'role'), message: '只能是 editable 或 readonly' })
  }
}

function lintCase(value: unknown, path: string, issues: Issue[]): void {
  if (!isObject(value)) {
    issues.push({ path, message: '应为对象' })
    return
  }
  stringAt(value, 'name', path, issues, { required: true })
  stringAt(value, 'stdin', path, issues)
  stringAt(value, 'expectedStdout', path, issues)
  boolAt(value, 'visible', path, issues)
  intAt(value, 'manualScore', path, issues, 0)
}

function lintReference(value: unknown, path: string, issues: Issue[]): void {
  if (!isObject(value)) {
    issues.push({ path, message: '应为对象' })
    return
  }
  const files = arrayAt(value, 'files', path, issues)
  files?.forEach((item, index) => lintFileItem(item, `${path}.files[${index}]`, issues))
  stringAt(value, 'entryFile', path, issues, { required: true, nonEmpty: true })
}

function lintCodeSpec(spec: Record<string, unknown>, path: string, issues: Issue[]): void {
  stringAt(spec, 'language', path, issues)
  stringAt(spec, 'entryFile', path, issues)
  const files = arrayAt(spec, 'files', path, issues)
  files?.forEach((item, index) => lintFileItem(item, `${path}.files[${index}]`, issues))
  const cases = arrayAt(spec, 'cases', path, issues)
  cases?.forEach((item, index) => lintCase(item, `${path}.cases[${index}]`, issues))
  if (spec.reference !== undefined) lintReference(spec.reference, `${path}.reference`, issues)
  stringArrayAt(spec, 'compileArgs', path, issues)
  intAt(spec, 'timeLimitMs', path, issues)
  intAt(spec, 'judgeTimeLimitMs', path, issues)
  intAt(spec, 'memoryLimitMb', path, issues)
  lintScoring(spec, path, issues)
}

function lintChoiceSpec(spec: Record<string, unknown>, path: string, issues: Issue[]): void {
  boolAt(spec, 'multiple', path, issues)
  stringArrayAt(spec, 'options', path, issues)
}

function lintBlankSpec(spec: Record<string, unknown>, path: string, issues: Issue[]): void {
  intAt(spec, 'blanks', path, issues, 0)
  intAt(spec, 'maxLength', path, issues, 1)
}

function lintScoring(value: Record<string, unknown>, path: string, issues: Issue[]): void {
  const scoring = value.scoring
  if (scoring === undefined) return
  if (scoring !== 'strict' && scoring !== 'partial') {
    issues.push({ path: joinPath(path, 'scoring'), message: '只能是 strict 或 partial' })
  }
}

function lintChoiceKey(key: Record<string, unknown>, path: string, issues: Issue[]): void {
  numberArrayAt(key, 'correct', path, issues)
  lintScoring(key, path, issues)
}

function lintBlankKey(key: Record<string, unknown>, path: string, issues: Issue[]): void {
  const slots = arrayAt(key, 'blanks', path, issues)
  if (slots === undefined && key.blanks === undefined) {
    issues.push({ path: joinPath(path, 'blanks'), message: '缺少该字段' })
  }
  slots?.forEach((item, index) => {
    const at = `${path}.blanks[${index}]`
    if (!isObject(item)) {
      issues.push({ path: at, message: '应为对象' })
      return
    }
    stringAt(item, 'answer', at, issues, { required: true })
    intAt(item, 'score', at, issues, 0)
  })
  const normalize = arrayAt(key, 'normalize', path, issues)
  normalize?.forEach((item, index) => {
    if (item !== 'trim' && item !== 'ignoreCase' && item !== 'fullWidth') {
      issues.push({ path: `${path}.normalize[${index}]`, message: '不认识的归一化' })
    }
  })
  lintScoring(key, path, issues)
}

function lintSub(value: unknown, path: string, issues: Issue[]): void {
  if (!isObject(value)) {
    issues.push({ path, message: '应为对象' })
    return
  }
  stringAt(value, 'id', path, issues, { required: true, nonEmpty: true })
  stringAt(value, 'prompt', path, issues)
  intAt(value, 'manualScore', path, issues, 0)

  const spec = objectAt(value, 'spec', path, issues)
  if (spec === undefined) {
    if (value.spec === undefined) issues.push({ path: `${path}.spec`, message: '缺少作答定义' })
    return
  }
  const kind = spec.kind
  if (kind === 'choice') lintChoiceSpec(spec, `${path}.spec`, issues)
  else if (kind === 'blank') lintBlankSpec(spec, `${path}.spec`, issues)
  else if (kind === 'code') lintCodeSpec(spec, `${path}.spec`, issues)
  else {
    issues.push({ path: `${path}.spec.kind`, message: `不认识的作答类型：${String(kind)}` })
    return
  }

  const key = objectAt(value, 'key', path, issues)
  if (kind === 'code') {
    if (key !== undefined) issues.push({ path: `${path}.key`, message: '编程小问的答案在用例里，不该有 key' })
    return
  }
  if (key === undefined) return // 还没填答案：允许，由 checkDraft 拦
  if (key.kind !== kind) {
    issues.push({ path: `${path}.key`, message: '答案类型与作答定义不一致' })
    return
  }
  if (kind === 'choice') lintChoiceKey(key, `${path}.key`, issues)
  else lintBlankKey(key, `${path}.key`, issues)
}

function lintQuestion(value: unknown, path: string, issues: Issue[]): void {
  if (!isObject(value)) {
    issues.push({ path, message: '应为对象' })
    return
  }
  stringAt(value, 'id', path, issues, { required: true, nonEmpty: true })
  stringAt(value, 'title', path, issues)
  intAt(value, 'manualScore', path, issues, 0)
  lintContent(value.content, `${path}.content`, issues)
  const subs = arrayAt(value, 'subs', path, issues)
  if (subs === undefined && value.subs === undefined) {
    issues.push({ path: joinPath(path, 'subs'), message: '缺少该字段' })
  }
  subs?.forEach((item, index) => lintSub(item, `${path}.subs[${index}]`, issues))
}

function lintSection(value: unknown, path: string, issues: Issue[]): void {
  if (!isObject(value)) {
    issues.push({ path, message: '应为对象' })
    return
  }
  stringAt(value, 'id', path, issues, { required: true, nonEmpty: true })
  stringAt(value, 'title', path, issues)
  const access = value.access
  if (access !== undefined && access !== 'open' && access !== 'gate') {
    issues.push({ path: joinPath(path, 'access'), message: '只能是 open 或 gate' })
  }
  intAt(value, 'score', path, issues, 0)
  const questions = arrayAt(value, 'questions', path, issues)
  if (questions === undefined && value.questions === undefined) {
    issues.push({ path: joinPath(path, 'questions'), message: '缺少该字段' })
  }
  questions?.forEach((item, index) => lintQuestion(item, `${path}.questions[${index}]`, issues))
}

function lintDelivery(value: Record<string, unknown>, path: string, issues: Issue[]): void {
  stringAt(value, 'paperSha256', path, issues, { required: true, nonEmpty: true })
  stringAt(value, 'answerSha256', path, issues, { required: true, nonEmpty: true })
  stringAt(value, 'dir', path, issues, { required: true })
  stringAt(value, 'at', path, issues, { required: true })
}

function lintDraftFile(file: Record<string, unknown>, issues: Issue[]): void {
  if (file.meta === undefined) {
    issues.push({ path: 'meta', message: '缺少试卷信息' })
  } else {
    const meta = objectAt(file, 'meta', '', issues)
    if (meta !== undefined) {
      stringAt(meta, 'examId', 'meta', issues, { required: true, nonEmpty: true })
      stringAt(meta, 'title', 'meta', issues)
      intAt(meta, 'durationMin', 'meta', issues)
      stringAt(meta, 'defaultLanguage', 'meta', issues)
    }
  }

  lintPolicy(file.policy, 'policy', issues)

  if (file.sections === undefined) {
    issues.push({ path: 'sections', message: '缺少区段列表' })
  } else {
    const sections = arrayAt(file, 'sections', '', issues)
    sections?.forEach((item, index) => lintSection(item, `sections[${index}]`, issues))
  }

  if (file.delivery !== undefined) {
    const delivery = objectAt(file, 'delivery', '', issues)
    if (delivery !== undefined) lintDelivery(delivery, 'delivery', issues)
  }

  if (file.savedAt !== undefined && typeof file.savedAt !== 'string') {
    issues.push({ path: 'savedAt', message: '应为字符串' })
  }
}

// ── 构造：校验通过后按模型重建（丢弃未知字段、补默认值） ──

function asObject(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>
}

function asArray(value: unknown): unknown[] {
  return value as unknown[]
}

function asString(value: unknown): string {
  return value as string
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function isScoring(value: unknown): value is 'strict' | 'partial' {
  return value === 'strict' || value === 'partial'
}

function pickPolicy(value: unknown): ExamPolicy {
  const out: ExamPolicy = { ...EDITOR_DEFAULT_POLICY, languages: [...EDITOR_DEFAULT_POLICY.languages] }
  if (!isObject(value)) return out
  const target = out as unknown as Record<string, unknown>
  for (const field of POLICY_FIELDS) {
    if (value[field] !== undefined) target[field] = value[field]
  }
  return out
}

function toContent(value: unknown): ContentBlock[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    const block = asObject(item)
    if (block.kind === 'text') return { kind: 'text', md: asString(block.md) }
    if (block.kind === 'code') {
      return {
        kind: 'code',
        language: asString(block.language),
        source: asString(block.source),
        ...(block.readonly !== undefined ? { readonly: block.readonly === true } : {}),
      }
    }
    return {
      kind: 'image',
      assetId: asString(block.assetId),
      ...(optionalString(block.alt) !== undefined ? { alt: asString(block.alt) } : {}),
    }
  })
}

function toFiles(value: unknown): DraftFile[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    const file = asObject(item)
    return {
      path: asString(file.path),
      content: typeof file.content === 'string' ? file.content : '',
      role: file.role === 'readonly' ? 'readonly' : 'editable',
    }
  })
}

function toCases(value: unknown): DraftCase[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    const entry = asObject(item)
    const expectedStdout = optionalString(entry.expectedStdout)
    const manualScore = optionalNumber(entry.manualScore)
    const expect = entry.expect === 'no-crash' ? 'no-crash' : undefined
    return {
      name: asString(entry.name),
      stdin: typeof entry.stdin === 'string' ? entry.stdin : '',
      ...(expectedStdout !== undefined ? { expectedStdout } : {}),
      visible: entry.visible === true,
      ...(manualScore !== undefined ? { manualScore } : {}),
      ...(expect !== undefined ? { expect } : {}),
    }
  })
}

function toReference(value: unknown): DraftReference {
  const raw = asObject(value)
  return { files: toFiles(raw.files), entryFile: asString(raw.entryFile) }
}

function toSpec(value: unknown, defaultLanguage: string): DraftSpec {
  const raw = asObject(value)

  if (raw.kind === 'choice') {
    return {
      kind: 'choice',
      multiple: raw.multiple === true,
      options: Array.isArray(raw.options) ? raw.options.map(asString) : [],
    }
  }

  if (raw.kind === 'blank') {
    const maxLength = optionalNumber(raw.maxLength)
    return {
      kind: 'blank',
      blanks: typeof raw.blanks === 'number' ? raw.blanks : 1,
      ...(maxLength !== undefined ? { maxLength } : {}),
    }
  }

  const language = typeof raw.language === 'string' ? raw.language : defaultLanguage
  const compileArgs = Array.isArray(raw.compileArgs) ? raw.compileArgs.map(asString) : undefined
  const timeLimitMs = optionalNumber(raw.timeLimitMs)
  const judgeTimeLimitMs = optionalNumber(raw.judgeTimeLimitMs)
  const memoryLimitMb = optionalNumber(raw.memoryLimitMb)
  const code: DraftCodeSpec = {
    kind: 'code',
    language,
    entryFile: typeof raw.entryFile === 'string' ? raw.entryFile : defaultEntryFile(language),
    files: toFiles(raw.files),
    cases: toCases(raw.cases),
    ...(raw.reference !== undefined ? { reference: toReference(raw.reference) } : {}),
    ...(compileArgs !== undefined ? { compileArgs } : {}),
    ...(timeLimitMs !== undefined ? { timeLimitMs } : {}),
    ...(judgeTimeLimitMs !== undefined ? { judgeTimeLimitMs } : {}),
    ...(memoryLimitMb !== undefined ? { memoryLimitMb } : {}),
    ...(isScoring(raw.scoring) ? { scoring: raw.scoring } : {}),
  }
  return code
}

function toKey(value: unknown): DraftKey | undefined {
  if (!isObject(value)) return undefined
  if (value.kind === 'choice') {
    return {
      kind: 'choice',
      correct: Array.isArray(value.correct) ? value.correct.map((item) => item as number) : [],
      ...(isScoring(value.scoring) ? { scoring: value.scoring } : {}),
    }
  }
  if (value.kind === 'blank') {
    const normalize = Array.isArray(value.normalize)
      ? value.normalize.map((item) => item as BlankNormalize)
      : undefined
    return {
      kind: 'blank',
      blanks: asArray(value.blanks).map((slot) => {
        const raw = asObject(slot)
        const score = optionalNumber(raw.score)
        return {
          answer: asString(raw.answer),
          ...(score !== undefined ? { score } : {}),
        }
      }),
      ...(normalize !== undefined ? { normalize } : {}),
      ...(isScoring(value.scoring) ? { scoring: value.scoring } : {}),
    }
  }
  return undefined
}

/**
 * 单选却存了多个正确答案 → 只留第一个。
 *
 * 2026-11-22 的单选点选 bug 会把 radio 的多次点选累积进 `correct`（界面上只显示最后一个），
 * 直到导出校验才暴露。旧草稿里已经有这种数据，打开时顺手归一——否则界面上看不出问题。
 */
function normalizeChoiceKey(spec: DraftSpec, key: DraftKey | undefined): DraftKey | undefined {
  if (key?.kind !== 'choice' || spec.kind !== 'choice' || spec.multiple) return key
  if (key.correct.length <= 1) return key
  return { ...key, correct: key.correct.slice(0, 1) }
}

function toSubs(value: unknown, defaultLanguage: string): DraftSub[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    const raw = asObject(item)
    const spec = toSpec(raw.spec, defaultLanguage)
    const key = normalizeChoiceKey(spec, toKey(raw.key))
    const prompt = optionalString(raw.prompt)
    const manualScore = optionalNumber(raw.manualScore)
    return {
      id: asString(raw.id),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(manualScore !== undefined ? { manualScore } : {}),
      spec,
      ...(key !== undefined ? { key } : {}),
    }
  })
}

function toQuestions(value: unknown, defaultLanguage: string): DraftQuestion[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    const raw = asObject(item)
    const title = optionalString(raw.title)
    const manualScore = optionalNumber(raw.manualScore)
    return {
      id: asString(raw.id),
      ...(title !== undefined ? { title } : {}),
      ...(manualScore !== undefined ? { manualScore } : {}),
      content: toContent(raw.content),
      subs: toSubs(raw.subs, defaultLanguage),
    }
  })
}

function toSections(value: unknown, defaultLanguage: string): DraftSection[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    const raw = asObject(item)
    return {
      id: asString(raw.id),
      title: typeof raw.title === 'string' ? raw.title : '',
      access: raw.access === 'gate' ? 'gate' : 'open',
      score: typeof raw.score === 'number' ? raw.score : 0,
      questions: toQuestions(raw.questions, defaultLanguage),
    }
  })
}

function toDelivery(value: unknown): Delivery {
  const raw = asObject(value)
  return {
    paperSha256: asString(raw.paperSha256),
    answerSha256: asString(raw.answerSha256),
    dir: asString(raw.dir),
    at: asString(raw.at),
  }
}

function toDraft(file: Record<string, unknown>): PaperDraft {
  const meta = asObject(file.meta)
  const defaultLanguage =
    typeof meta.defaultLanguage === 'string' && meta.defaultLanguage !== '' ? meta.defaultLanguage : 'c'
  const delivery = file.delivery !== undefined ? toDelivery(file.delivery) : undefined
  const savedAt = optionalString(file.savedAt)

  return {
    version: DRAFT_VERSION,
    meta: {
      examId: asString(meta.examId),
      title: typeof meta.title === 'string' ? meta.title : '',
      durationMin: typeof meta.durationMin === 'number' ? meta.durationMin : DEFAULT_DURATION_MIN,
      defaultLanguage,
    },
    policy: pickPolicy(file.policy),
    sections: toSections(file.sections, defaultLanguage),
    ...(delivery !== undefined ? { delivery } : {}),
    ...(savedAt !== undefined ? { savedAt } : {}),
  }
}
