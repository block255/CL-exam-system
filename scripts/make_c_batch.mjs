/**
 * 造一份**更完善的 C 语言试用批**：7 名考生（6 份提交 + 1 名缺考），覆盖单选 / 多选 / 填空 / 编程
 * 的各类得分情形，产物留在 `test_data\样例\C语言测试\`（重跑覆盖旧批次与旧成绩表）。
 *
 * 运行（仓库根）：
 *   node scripts/make_c_batch.mjs
 *
 * 设计表（谁覆盖哪一类）见 `notes/dev_log/2026-11-24-C批次.md`；本脚本末尾的自检会把
 * 每个学生的预期总分算出来，与 EXPECTED 对照，不一致就**不产出批次**。
 *
 * 预期分不是手算的：选择题/填空题用 `packages/grader-core` 的计分函数，
 * 编程题把每个变体真的编译并跑一遍答案用例，再用同一个 `scoreCode` 算。
 */
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { scoreBlank, scoreChoice, scoreCode } from '../packages/grader-core/src/score.ts'

const REPO = join(import.meta.dirname, '..')
const SRC_DIR = join(REPO, 'test_data', '样例', 'C语言测试')
const OUT_DIR = SRC_DIR
const PAPER_PATH = join(SRC_DIR, 'C语言试卷-模拟-paper.json')
const ANSWER_PATH = join(SRC_DIR, 'C语言试卷-模拟-answer.json')
const DRAFT_PATH = join(SRC_DIR, 'C语言试卷-模拟.examdraft.json')
const GCC = join(REPO, 'tools', 'mingw', 'bin', 'gcc.exe')
const PROBE_DIR = join(REPO, '_cache', 'cbatch-probe')
/** gcc 的临时文件也必须在工作区内：沙箱不让它写 %TEMP%（`Cannot create temporary file ... Permission denied`） */
const PROBE_TMP = join(REPO, '_cache', 'cbatch-tmp')
mkdirSync(PROBE_TMP, { recursive: true })
const GCC_ENV = { ...process.env, TMP: PROBE_TMP, TEMP: PROBE_TMP }

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const text = (value) => new TextEncoder().encode(value)
const pad = (n) => String(n).padStart(2, '0')
const stamp = (date) =>
  `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`

/** 与 server / editor 同一套规则：非法字符换 `_`、去结尾点空格、最多 120 字 */
function safeFileBase(title, fallback) {
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
  let base = title
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim()
    .replace(/[. ]+$/, '')
  if (base === '') base = fallback
  if (reserved.test(base)) base = `_${base}`
  if (base.length > 120) base = base.slice(0, 120).trim() || fallback
  return base
}

// ── 输入 ────────────────────────────────────────────────
const paperBytes = await readFile(PAPER_PATH)
const paper = JSON.parse(paperBytes.toString('utf8'))
const answer = JSON.parse(await readFile(ANSWER_PATH, 'utf8'))
const draft = JSON.parse(await readFile(DRAFT_PATH, 'utf8'))
const paperSha256 = sha256(paperBytes)
if (answer.paperSha256 !== paperSha256) {
  throw new Error(`答案的 paperSha256 与卷子不一致：${answer.paperSha256.slice(0, 8)} ≠ ${paperSha256.slice(0, 8)}`)
}
if (answer.examId !== paper.examId) throw new Error('答案的 examId 与卷子不一致')

/** subId → 草稿里的 spec（含 reference 参考解） */
const specs = new Map()
for (const section of draft.sections) {
  for (const question of section.questions) {
    for (const sub of question.subs ?? []) specs.set(sub.id, sub.spec)
  }
}

/** 按卷面顺序列出所有判分小问（跳过抽屉） */
const subs = []
for (const section of paper.sections) {
  for (const question of section.questions) {
    for (const sub of question.subs) {
      if (sub.submit === false) continue
      const key = answer.subs[sub.id]
      if (key === undefined) throw new Error(`答案里没有 ${sub.id}`)
      subs.push({ id: sub.id, kind: sub.answer.kind, spec: sub.answer, key })
    }
  }
}

// ── 考生与覆盖矩阵 ───────────────────────────────────────
// 覆盖：单选对/错、多选全对/漏选无错选/有错选、填空对/错/多空一对错、
//       编程编译错/能编译但全错/部分用例/全过/未作答、满分、缺考。
const ROSTER = [
  { studentId: '2023001', name: '张三', note: '全对（满分）' },
  { studentId: '2023002', name: '李四', note: '单选错 1；多选漏选无错选；q12 编译不过' },
  { studentId: '2023003', name: '王五', note: '多选有错选；q10 多空一对错；q11 能编译但输出全错' },
  { studentId: '2023004', name: '赵六', note: '单选错 1；多选漏选；q7/q8 填空错；q12 部分用例（6/8）' },
  { studentId: '2023005', name: '孙七', note: '客观题一半对；六道编程全部未作答' },
  { studentId: '2023006', name: '周八', note: '客观题全错；编程全部参考解' },
  { studentId: '2023007', name: '吴九', note: '缺考（无提交）' },
]

const PROFILES = {
  '2023001': {},
  '2023002': { choices: { 'q3-1': [0], 'q6-1': [0, 2] }, code: { 'q12-1': 'compile-error' } },
  '2023003': { choices: { 'q6-1': [0, 9] }, blanks: { 'q10-1': ['&c', '错'] }, code: { 'q11-1': 'all-wrong' } },
  '2023004': {
    choices: { 'q1-1': [1], 'q6-1': [0, 2, 3] },
    blanks: { 'q7-1': ['错'], 'q8-1': ['错'] },
    code: { 'q12-1': 'partial' },
  },
  '2023005': {
    choices: { 'q3-1': [0], 'q4-1': [0], 'q6-1': [0], 'q15-3': [0] },
    blanks: { 'q9-1': ['错'] },
    skipAllCode: true,
  },
  '2023006': { allChoicesWrong: true, allBlanksWrong: true },
  '2023007': { absent: true },
}

/** 预期总分（自检用；与生成后的计算值不一致就报错） */
const EXPECTED = {
  '2023001': 100.0,
  '2023002': 85.6,
  '2023003': 84.0,
  '2023004': 84.4,
  '2023005': 32.8,
  '2023006': 51.0,
}

// ── 参考解 → 学生文件 ───────────────────────────────────
/** 草稿里的参考解文本；q14 的参考解里重复了一份 main，只取 conversion 这一段 */
function referenceText(subId) {
  const spec = specs.get(subId)
  const files = spec?.reference?.files ?? []
  if (files.length === 0) throw new Error(`${subId} 的草稿里没有参考解`)
  let content = files.map((file) => file.content).join('\n')
  if (subId === 'q14-1') content = content.split('\n#define SIZE 100')[0].trimEnd() + '\n'
  return content
}

/** 按 spec 的文件角色铺一份提交文件：可改的换成给定内容，只读的原样带上 */
function filesWith(sub, editableContent) {
  return sub.spec.files.map((file) => ({
    path: file.path,
    role: file.role === 'readonly' ? 'readonly' : 'editable',
    content: file.role === 'readonly' ? file.content : editableContent,
  }))
}

/** 一个编程小问的某个变体 → 学生文件列表 */
function codeFiles(sub, variant) {
  const ref = referenceText(sub.id)
  if (variant === 'ref') return filesWith(sub, ref)
  if (variant === 'compile-error') {
    if (sub.id !== 'q12-1') throw new Error('编译错变体只给 q12-1 用')
    return filesWith(sub, `${ref}\nthis is not valid C;\n`)
  }
  if (variant === 'all-wrong') {
    if (sub.id !== 'q11-1') throw new Error('全错变体只给 q11-1 用')
    return filesWith(sub, '#include <stdio.h>\nint main(void){ printf("-999"); return 0; }\n')
  }
  if (variant === 'partial') {
    if (sub.id !== 'q12-1') throw new Error('部分变体只给 q12-1 用')
    if (!ref.includes('(double)sum/num')) throw new Error('q12-1 参考解里没有 (double)sum/num，部分变体失效')
    return filesWith(sub, ref.replace('(double)sum/num', '(double)(sum/num)'))
  }
  throw new Error(`不认识的变体：${variant}`)
}

// ── 每个学生的答案 ──────────────────────────────────────
function wrongChoice(chosenCorrect) {
  for (let i = 0; i < 10; i += 1) if (!chosenCorrect.includes(i)) return [i]
  throw new Error('没有可选错项')
}

function answersFor(profile) {
  const answers = {}
  for (const sub of subs) {
    if (sub.kind === 'choice') {
      let value
      if (profile.allChoicesWrong === true) value = sub.id === 'q6-1' ? [1, 9] : wrongChoice(sub.key.correct)
      else value = profile.choices?.[sub.id] ?? [...sub.key.correct]
      answers[sub.id] = { kind: 'choice', value }
    } else if (sub.kind === 'blank') {
      let value
      if (profile.allBlanksWrong === true) value = sub.key.blanks.map(() => '错')
      else value = profile.blanks?.[sub.id] ?? sub.key.blanks.map((blank) => blank.answer)
      answers[sub.id] = { kind: 'blank', value }
    } else if (sub.kind === 'code') {
      if (profile.skipAllCode === true) continue
      const variant = profile.code?.[sub.id] ?? 'ref'
      if (variant === 'skip') continue
      const files = codeFiles(sub, variant)
      answers[sub.id] = {
        kind: 'code',
        language: sub.spec.language,
        entryFile: sub.spec.entryFile,
        files: files.map((file) => ({
          path: file.path,
          sha256: sha256(text(file.content)),
          size: text(file.content).length,
          role: file.role,
        })),
      }
    }
  }
  return answers
}

/** 提交 zip：submission.json + files/<小问>/<文件名> */
function buildSubmission(entry) {
  const profile = PROFILES[entry.studentId] ?? {}
  if (profile.absent === true) return null
  const answers = answersFor(profile)
  const submission = {
    schema: 1,
    contract: 'submission',
    examId: paper.examId,
    paperSha256,
    studentId: entry.studentId,
    name: entry.name,
    submissionId: randomUUID(),
    startedAt: '2026-11-24T09:00:00+08:00',
    submittedAt: '2026-11-24T10:58:00+08:00',
    reason: 'manual',
    edition: 'release',
    client: { version: '0.1.0', platform: 'win32', engine: '0.2.0', buildAt: '2026-11-24T00:00:00.000Z' },
    policySnapshot: paper.policy ?? {},
    answers,
  }
  const entries = { 'submission.json': text(JSON.stringify(submission, null, 2)) }
  for (const [subId, value] of Object.entries(answers)) {
    if (value.kind !== 'code') continue
    for (const file of value.files) {
      const content = codeFiles(
        { id: subId, spec: specs.get(subId) },
        PROFILES[entry.studentId]?.code?.[subId] ?? 'ref',
      ).find((item) => item.path === file.path)
      if (content === undefined) throw new Error(`${subId} 缺少文件 ${file.path}`)
      entries[`files/${subId}/${file.path}`] = text(content.content)
    }
  }
  return { submission, zip: zipSync(entries, { level: 0 }) }
}

// ── 自检：把预期分真的算出来（编译 + 跑用例 + 同一套计分函数）──────
const scoreDir = PROBE_DIR
rmSync(scoreDir, { recursive: true, force: true })
mkdirSync(scoreDir, { recursive: true })

function normalizeOutput(value) {
  const lines = value.split(/\r?\n/).map((line) => line.replace(/[ \t]+$/, ''))
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.join('\n')
}

/** 编译并跑完全部用例，返回 scoreCode 的结果 */
function scoreCodeSubmission(sub, files) {
  const dir = join(scoreDir, sub.id)
  mkdirSync(dir, { recursive: true })
  for (const file of files) writeFileSync(join(dir, file.path), file.content, 'utf8')
  const exe = join(dir, 'prog.exe')
  try {
    execFileSync(GCC, ['-std=c11', '-O0', '-o', exe, join(dir, sub.spec.entryFile)], {
      stdio: 'pipe',
      env: GCC_ENV,
    })
  } catch {
    return { score: 0, verdict: 'compile-error' }
  }
  const caseResults = []
  for (const item of sub.key.cases) {
    let out = ''
    let exited = false
    try {
      out = execFileSync(exe, [], { input: item.stdin, timeout: 10000, encoding: 'utf8' })
      exited = true
    } catch {
      exited = false
    }
    const ok =
      item.expect === 'no-crash'
        ? exited
        : exited && normalizeOutput(out) === normalizeOutput(item.expectedStdout)
    caseResults.push({
      name: item.name,
      verdict: ok ? 'pass' : 'fail',
      score: ok ? item.score : 0,
      max: item.score,
    })
  }
  return scoreCode(sub.key, caseResults, true)
}

const computed = new Map()
for (const entry of ROSTER) {
  const profile = PROFILES[entry.studentId] ?? {}
  if (profile.absent === true) continue
  const answers = answersFor(profile)
  const rows = []
  let total = 0
  for (const sub of subs) {
    const value = answers[sub.id]
    if (value === undefined) {
      rows.push({ id: sub.id, score: 0, verdict: 'unanswered' })
      continue
    }
    if (sub.kind === 'choice') {
      const result = scoreChoice(sub.key, value.value)
      total += result.score
      rows.push({ id: sub.id, score: result.score, verdict: result.verdict })
    } else if (sub.kind === 'blank') {
      const result = scoreBlank(sub.key, value.value)
      total += result.score
      rows.push({ id: sub.id, score: result.score, verdict: result.verdict })
    } else {
      const files = codeFiles(sub, profile.code?.[sub.id] ?? 'ref')
      const result = scoreCodeSubmission(sub, files)
      total += result.score
      rows.push({ id: sub.id, score: result.score, verdict: result.verdict })
    }
  }
  computed.set(entry.studentId, { total: Math.round(total * 100) / 100, rows })
}

for (const [studentId, expected] of Object.entries(EXPECTED)) {
  const actual = computed.get(studentId)
  if (actual === undefined) throw new Error(`${studentId} 没有算出预期分`)
  if (Math.abs(actual.total - expected) > 0.001) {
    const detail = actual.rows.map((row) => `${row.id}=${row.score}(${row.verdict})`).join(' ')
    throw new Error(`预期分对不上：${studentId} 期望 ${expected}，算出 ${actual.total}\n  ${detail}`)
  }
}

// ── 批次包 ──────────────────────────────────────────────
const at = new Date()
const batchId = `${paper.examId}-${stamp(at)}`
const submissions = new Map()
for (const entry of ROSTER) {
  const built = buildSubmission(entry)
  if (built !== null) submissions.set(entry.studentId, built)
}

const batchEntries = {}
batchEntries['paper.json'] = new Uint8Array(paperBytes)
batchEntries['meta.json'] = text(
  JSON.stringify(
    {
      schema: 1,
      contract: 'batch',
      batchId,
      examId: paper.examId,
      examTitle: paper.title,
      paperSha256,
      receivedFrom: '2026-11-24T09:00:00+08:00',
      receivedTo: '2026-11-24T10:58:00+08:00',
      studentCount: ROSTER.length,
      submittedCount: submissions.size,
      serverVersion: '0.1.0-trial',
      createdAt: at.toISOString(),
    },
    null,
    2,
  ),
)
batchEntries['students.json'] = text(
  JSON.stringify(
    ROSTER.map((entry) => ({ studentId: entry.studentId, name: entry.name })),
    null,
    2,
  ),
)
const checksums = {}
for (const [studentId, built] of submissions) {
  batchEntries[`submissions/${studentId}/submission.zip`] = built.zip
  checksums[`submissions/${studentId}/submission.zip`] = sha256(built.zip)
}
batchEntries['checksums.json'] = text(JSON.stringify(checksums, null, 2))

const batchName = `${safeFileBase(paper.title, paper.examId)}-batch-${stamp(at)}.zip`

// 覆盖：目录里只留最新一份批次与最新成绩表
await mkdir(OUT_DIR, { recursive: true })
for (const name of await readdir(OUT_DIR)) {
  if (/^.*-batch-\d{8}-\d{4}\.zip$/.test(name) || /^.*-成绩-\d{8}-\d{4}\.(xlsx|csv)$/.test(name)) {
    await rm(join(OUT_DIR, name), { force: true })
  }
}
await writeFile(join(OUT_DIR, batchName), zipSync(batchEntries, { level: 0 }))

// 自检 2：提交里每个文件的哈希与 zip 内容一致
for (const [studentId, built] of submissions) {
  for (const [subId, value] of Object.entries(built.submission.answers)) {
    if (value.kind !== 'code') continue
    for (const file of value.files) {
      const content = codeFiles(
        { id: subId, spec: specs.get(subId) },
        PROFILES[studentId]?.code?.[subId] ?? 'ref',
      ).find((item) => item.path === file.path)
      if (sha256(text(content.content)) !== file.sha256) throw new Error(`${studentId} ${subId}/${file.path} 哈希不符`)
    }
  }
}

console.log('C 语言批次已生成：')
console.log(`  批次包  ${join(OUT_DIR, batchName)}`)
console.log(`  批次    ${batchId}`)
console.log(`  学生    ${ROSTER.length} 人（提交 ${submissions.size} 人，缺考 ${ROSTER.length - submissions.size} 人）`)
console.log('')
console.log('  学号      姓名  预期总分  覆盖')
for (const entry of ROSTER) {
  const score = computed.get(entry.studentId)?.total
  console.log(
    `  ${entry.studentId}  ${entry.name}  ${(score ?? 0).toFixed(2).padStart(6)}   ${entry.note}`,
  )
}
console.log('')
for (const [studentId, value] of computed) {
  const failed = value.rows.filter((row) => row.verdict !== 'correct').map((row) => `${row.id}:${row.score}(${row.verdict})`)
  console.log(`  ${studentId} ${failed.length === 0 ? '全对' : failed.join(' ')}`)
}
