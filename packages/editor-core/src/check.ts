/**
 * 导出前校验。一次列全，不遇到第一个就停。
 */
import { isSingleSegmentPath } from '@hust-exam/shared'
import { KNOWN_LANGUAGES } from './defaults.ts'
import { computeScores } from './score.ts'
import type { DraftQuestion, DraftSection, DraftSub, PaperDraft } from './types.ts'

export interface Issue {
  /** 形如 `sections[1].questions[0].subs[2].cases[0]` */
  path: string
  message: string
}

function isNonNegativeInt(value: number): boolean {
  return Number.isInteger(value) && value >= 0
}

function checkFiles(
  files: Array<{ path: string; content: string }>,
  base: string,
  issues: Issue[],
): void {
  if (files.length === 0) {
    issues.push({ path: base, message: '至少一个文件' })
    return
  }
  const seen = new Set<string>()
  for (const [index, file] of files.entries()) {
    const path = `${base}.files[${index}]`
    if (!isSingleSegmentPath(file.path)) {
      issues.push({ path, message: `文件名必须是单段：${file.path}` })
    }
    const key = file.path.toLowerCase()
    if (seen.has(key)) {
      issues.push({ path, message: `文件名重复：${file.path}` })
    }
    seen.add(key)
  }
}

function checkReference(sub: Extract<DraftSub['spec'], { kind: 'code' }>, base: string, issues: Issue[]): void {
  if (sub.reference === undefined) return
  const files = sub.reference.files
  checkFiles(files, `${base}.reference`, issues)
  if (!files.some((file) => file.path === sub.reference?.entryFile)) {
    issues.push({ path: `${base}.reference.entryFile`, message: '参考解入口不在文件里' })
  }
}

function checkChoice(sub: DraftSub, base: string, issues: Issue[]): void {
  if (sub.spec.kind !== 'choice') return
  const options = sub.spec.options
  if (options.length < 2) {
    issues.push({ path: `${base}.spec.options`, message: '选择题至少 2 个选项' })
  }
  const trimmed = options.map((option) => option.trim())
  if (trimmed.some((option) => option === '')) {
    issues.push({ path: `${base}.spec.options`, message: '选项文本不能为空' })
  }
  if (new Set(trimmed).size !== trimmed.length) {
    issues.push({ path: `${base}.spec.options`, message: '选项文本不能重复' })
  }
  const key = sub.key
  if (key === undefined || key.kind !== 'choice') {
    issues.push({ path: `${base}.key`, message: '缺少选择题答案' })
    return
  }
  if (key.correct.length < 1) {
    issues.push({ path: `${base}.key.correct`, message: '至少选 1 个正确答案' })
  }
  if (!sub.spec.multiple && key.correct.length !== 1) {
    issues.push({ path: `${base}.key.correct`, message: '单选题只能有 1 个正确答案' })
  }
  for (const index of key.correct) {
    if (!Number.isInteger(index) || index < 0 || index >= options.length) {
      issues.push({ path: `${base}.key.correct`, message: `正确答案下标越界：${index}` })
    }
  }
}

function checkBlank(sub: DraftSub, base: string, issues: Issue[]): void {
  if (sub.spec.kind !== 'blank') return
  if (sub.spec.blanks < 1) {
    issues.push({ path: `${base}.spec.blanks`, message: '空数至少 1' })
  }
  if (sub.manualScore !== undefined) {
    issues.push({ path: `${base}.manualScore`, message: '填空题的分由各空决定，不能设手动分' })
  }
  const key = sub.key
  if (key === undefined || key.kind !== 'blank') {
    issues.push({ path: `${base}.key`, message: '缺少填空题答案' })
    return
  }
  if (key.blanks.length !== sub.spec.blanks) {
    issues.push({ path: `${base}.key.blanks`, message: '答案的空数与题面的空数不一致' })
  }
  key.blanks.forEach((slot, index) => {
    if (slot.answer.trim() === '') {
      issues.push({ path: `${base}.key.blanks[${index}]`, message: '这一空还没填答案' })
    }
    if (slot.score !== undefined && !isNonNegativeInt(slot.score)) {
      issues.push({ path: `${base}.key.blanks[${index}].score`, message: '空的分必须是非负整数' })
    }
  })
}

function checkCode(sub: DraftSub, base: string, issues: Issue[]): void {
  if (sub.spec.kind !== 'code') return
  const spec = sub.spec
  if (!KNOWN_LANGUAGES.includes(spec.language as (typeof KNOWN_LANGUAGES)[number])) {
    issues.push({ path: `${base}.spec.language`, message: `不认识的语言：${spec.language}` })
  }
  checkFiles(spec.files, `${base}.spec`, issues)
  if (spec.entryFile === '') {
    issues.push({ path: `${base}.spec.entryFile`, message: '入口文件不能为空' })
  } else if (!spec.files.some((file) => file.path === spec.entryFile)) {
    issues.push({ path: `${base}.spec.entryFile`, message: '入口文件不在文件里' })
  }
  if (spec.cases.length === 0) {
    issues.push({ path: `${base}.spec.cases`, message: '至少一条用例' })
  }
  const names = new Set<string>()
  spec.cases.forEach((item, index) => {
    const path = `${base}.spec.cases[${index}]`
    if (item.name.trim() === '') {
      issues.push({ path, message: '用例名不能为空' })
    } else if (names.has(item.name)) {
      issues.push({ path, message: `用例名重复：${item.name}` })
    }
    names.add(item.name)
    if (item.expect !== 'no-crash' && item.expectedStdout === undefined) {
      issues.push({ path, message: '期望输出还没填（或改成「只要求不崩溃」）' })
    }
    if (item.manualScore !== undefined && !isNonNegativeInt(item.manualScore)) {
      issues.push({ path, message: '用例分必须是非负整数' })
    }
  })
  // 三个参数必须显式有值：编辑器新建时就填好默认值，清空又没重填 = 没填完
  if (spec.timeLimitMs === undefined) {
    issues.push({ path: `${base}.spec.timeLimitMs`, message: '展示用例时限没填（默认 10000 ms）' })
  } else if (!Number.isInteger(spec.timeLimitMs) || spec.timeLimitMs < 1 || spec.timeLimitMs > 60000) {
    issues.push({ path: `${base}.spec.timeLimitMs`, message: '展示用例时限必须在 1–60000 ms' })
  }
  if (spec.judgeTimeLimitMs === undefined) {
    issues.push({ path: `${base}.spec.judgeTimeLimitMs`, message: '判题时限没填（默认 10000 ms）' })
  } else if (!Number.isInteger(spec.judgeTimeLimitMs) || spec.judgeTimeLimitMs < 1 || spec.judgeTimeLimitMs > 60000) {
    issues.push({ path: `${base}.spec.judgeTimeLimitMs`, message: '判题时限必须在 1–60000 ms' })
  }
  if (spec.memoryLimitMb === undefined) {
    issues.push({ path: `${base}.spec.memoryLimitMb`, message: '内存上限没填（默认 512 MB）' })
  } else if (!Number.isInteger(spec.memoryLimitMb) || spec.memoryLimitMb < 1) {
    issues.push({ path: `${base}.spec.memoryLimitMb`, message: '内存上限必须是正整数' })
  }
  if (sub.manualScore !== undefined) {
    issues.push({ path: `${base}.manualScore`, message: '编程小问的分数由用例分决定，不能设手动分' })
  }
  checkReference(spec, base, issues)
}

function hasStem(question: DraftQuestion): boolean {
  return question.content.some((block) => {
    if (block.kind === 'text') return block.md.trim() !== ''
    if (block.kind === 'code') return block.source.trim() !== ''
    return true
  })
}

function checkQuestion(question: DraftQuestion, base: string, issues: Issue[]): void {
  if (!hasStem(question)) {
    issues.push({ path: `${base}.content`, message: '题干还没写' })
  }
  if (question.subs.length === 0) {
    issues.push({ path: `${base}.subs`, message: '每题至少一个作答项' })
  }
  if (question.manualScore !== undefined && !isNonNegativeInt(question.manualScore)) {
    issues.push({ path: `${base}.manualScore`, message: '题目分必须是非负整数' })
  }
  const codeSubs = question.subs.filter((sub) => sub.spec.kind === 'code')
  if (codeSubs.length > 1) {
    issues.push({ path: `${base}.subs`, message: '一道题最多一个编程小问' })
  }
  // 题的"主体类型"由内容决定：有编程小问 = 编程题（可以带前菜）；否则是小题，只能有一个作答项
  if (codeSubs.length === 0 && question.subs.length > 1) {
    issues.push({ path: `${base}.subs`, message: '选择题/填空题只能有一个作答项；要多问请用编程题' })
  }
  const subIds = new Set<string>()
  question.subs.forEach((sub, index) => {
    const path = `${base}.subs[${index}]`
    if (subIds.has(sub.id)) issues.push({ path, message: `小问 id 重复：${sub.id}` })
    subIds.add(sub.id)
    if (sub.manualScore !== undefined && !isNonNegativeInt(sub.manualScore)) {
      issues.push({ path: `${path}.manualScore`, message: '小问分必须是非负整数' })
    }
    checkChoice(sub, path, issues)
    checkBlank(sub, path, issues)
    checkCode(sub, path, issues)
  })
}

function checkSection(section: DraftSection, index: number, issues: Issue[]): void {
  const base = `sections[${index}]`
  if (!isNonNegativeInt(section.score)) {
    issues.push({ path: `${base}.score`, message: '阶段分必须是非负整数' })
  }
  if (index === 0 && section.access === 'gate') {
    issues.push({ path: `${base}.access`, message: '第一个区段不能是门控段' })
  }
  if (section.questions.length === 0) {
    issues.push({ path: `${base}.questions`, message: '每个区段至少一道题' })
  }
  const ids = new Set<string>()
  section.questions.forEach((question, qi) => {
    if (ids.has(question.id)) {
      issues.push({ path: `${base}.questions[${qi}]`, message: `题目 id 重复：${question.id}` })
    }
    ids.add(question.id)
    checkQuestion(question, `${base}.questions[${qi}]`, issues)
  })
}

export function checkDraft(draft: PaperDraft): Issue[] {
  const issues: Issue[] = []

  if (!/^[A-Za-z0-9_-]+$/.test(draft.meta.examId)) {
    issues.push({ path: 'meta.examId', message: 'examId 只能含字母、数字、下划线和连字符' })
  }
  if (draft.meta.title.trim() === '') {
    issues.push({ path: 'meta.title', message: '试卷标题不能为空' })
  }
  if (!Number.isInteger(draft.meta.durationMin) || draft.meta.durationMin < 1 || draft.meta.durationMin > 600) {
    issues.push({ path: 'meta.durationMin', message: '默认时长必须是 1~600 的整数' })
  }
  if (draft.sections.length === 0) {
    issues.push({ path: 'sections', message: '至少一个区段' })
  }

  const sectionIds = new Set<string>()
  draft.sections.forEach((section, index) => {
    if (sectionIds.has(section.id)) {
      issues.push({ path: `sections[${index}]`, message: `区段 id 重复：${section.id}` })
    }
    sectionIds.add(section.id)
    checkSection(section, index, issues)
  })

  const scores = computeScores(draft)
  for (const issue of scores.issues) issues.push(issue)
  return issues
}
