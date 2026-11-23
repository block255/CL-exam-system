/**
 * 拿试用批次包跑一遍完整判题（不经过 Electron）：读包 → 逐学生判 → 落盘 → 导出。
 *
 * 运行（仓库根）：
 *   node scripts/grade_trial.mjs
 *
 * 输入是 `scripts/make_trial_batch.mjs` 生成的 `test_data\trial-batch\`；
 * 输出写回同一个目录（`results.json` + `out\*.xlsx|*.csv`），都不入库。
 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  assembleResults,
  exportResults,
  gradeStudent,
  loadInputs,
  writeResults,
} from '../grader-shell/src/index.ts'

const REPO = join(import.meta.dirname, '..')
const DIR = join(REPO, 'test_data', 'trial-batch')

const names = await readdir(DIR)
const batchName = names.find((name) => name.endsWith('.zip'))
const answerName = names.find((name) => name.endsWith('-answer.json'))
if (batchName === undefined || answerName === undefined) {
  throw new Error('找不到试用批次包/答案；先跑 node scripts/make_trial_batch.mjs')
}

const inputs = await loadInputs(join(DIR, batchName), join(DIR, answerName))
const { batch, answer } = inputs
const workRoot = join(DIR, 'tmp')
const options = {
  toolsRoot: join(REPO, 'tools'),
  languagesDir: join(REPO, 'packages', 'runner-core', 'languages'),
  runtimeDir: join(REPO, 'packages', 'runner-core', 'runtime'),
  installRoot: REPO,
  workRoot,
}

const byStudent = new Map()
for (const student of batch.students) {
  const submission = batch.submissions.get(student.studentId)
  const submissionError = batch.submissionErrors.get(student.studentId)
  const result = await gradeStudent({
    studentId: student.studentId,
    name: student.name,
    ...(submission !== undefined ? { submission } : {}),
    ...(submissionError !== undefined ? { submissionError } : {}),
    paper: batch.paper,
    answer: answer.answer,
    options,
  })
  byStudent.set(student.studentId, result)
  const detail = result.subs
    .map((sub) => `${sub.subId}=${sub.verdict}(${sub.autoScore}/${sub.max})`)
    .join('  ')
  console.log(`${student.studentId} ${student.name}  ${result.status}  total=${result.total}  ${detail}`)
}

const results = assembleResults({
  batch,
  answer: answer.answer,
  byStudent,
  answerSha256: answer.sha256,
  machine: 'dev',
})
const resultsPath = join(DIR, 'results.json')
await writeResults(resultsPath, results)
const outDir = join(DIR, 'out')
const xlsx = await exportResults(results, outDir, 'xlsx')
const csv = await exportResults(results, outDir, 'csv')

console.log('')
console.log(`判题记录  ${resultsPath}`)
console.log(`人数      ${results.studentCount}（已判 ${results.gradedCount} / 缺考 ${results.missingCount} / 出错 ${results.errorCount} / 待判 ${results.pendingCount}）`)
console.log(`导出      ${xlsx}`)
console.log(`导出      ${csv}`)
