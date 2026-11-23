/**
 * 造一个**试用批次包**，给判题器开发/手测用。
 *
 * 输入（不入库，只在本机）：`test_data\样例\C语言试卷-模拟-paper.json` 与 `-answer.json`。
 * 输出：`test_data\trial-batch\<标题>-batch-<时刻>.zip` + 一份同名 `<标题>-answer.json`。
 *
 * 里面四个学生，覆盖判题器要看的几种情况：
 *   2023001 张三：选填全对；代码交的是题目初始文件（能编译、跑不过）→ 部分分
 *   2023002 李四：选填部分对；代码文件故意写坏 → 编译错
 *   2023003 王五：只答第一段；编程题空着 → 未作答
 *   2023004 赵六：没有提交 → 缺考
 *
 * 运行（仓库根）：
 *   node scripts/make_trial_batch.mjs
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { zipSync } from 'fflate'

const REPO = join(import.meta.dirname, '..')
const SRC_DIR = join(REPO, 'test_data', '样例')
const PAPER_PATH = join(SRC_DIR, 'C语言试卷-模拟-paper.json')
const ANSWER_PATH = join(SRC_DIR, 'C语言试卷-模拟-answer.json')
const OUT_DIR = join(REPO, 'test_data', 'trial-batch')

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const text = (value) => new TextEncoder().encode(value)
const pad = (n) => String(n).padStart(2, '0')
const stamp = (date) => `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`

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

const paperBytes = await readFile(PAPER_PATH)
const paper = JSON.parse(paperBytes.toString('utf8'))
const answer = JSON.parse(await readFile(ANSWER_PATH, 'utf8'))
const paperSha256 = sha256(paperBytes)

if (answer.paperSha256 !== paperSha256) {
  throw new Error(`答案的 paperSha256 与试卷文件不一致：${answer.paperSha256.slice(0, 8)} ≠ ${paperSha256.slice(0, 8)}`)
}

const at = new Date()
const batchId = `${paper.examId}-${stamp(at)}`

const roster = [
  { studentId: '2023001', name: '张三' },
  { studentId: '2023002', name: '李四' },
  { studentId: '2023003', name: '王五' },
  { studentId: '2023004', name: '赵六' },
]

/** 这个学生是否答这一段：赵六没提交；王五只答第一段 */
function answersSection(studentId, sectionIndex) {
  if (studentId === '2023004') return false
  if (studentId === '2023003') return sectionIndex === 0
  return true
}

function choiceValue(studentId, subId, key) {
  const correct = [...key.correct]
  if (studentId === '2023001') return correct
  // 李四：故意选错一个；若正确答案是 [0]，改选 1
  const wrong = correct.includes(0) ? 1 : 0
  return [wrong]
}

function blankValues(studentId, key) {
  const values = key.blanks.map((blank) => blank.answer)
  if (studentId === '2023002' && values.length > 0) values[0] = '（错）'
  return values
}

function codeAnswer(studentId, spec) {
  // 张三 / 李四都交题目给的文件；李四把每个文件都写坏，制造编译错
  const files = spec.files.map((file, index) => {
    const broken = studentId === '2023002' && index === 0
    const content = broken ? `${file.content}\nthis is not valid C;\n` : file.content
    return { path: file.path, content, role: file.role === 'readonly' ? 'readonly' : 'editable' }
  })
  return {
    kind: 'code',
    language: spec.language,
    entryFile: spec.entryFile,
    files,
  }
}

/** 生成一个学生的提交包（zip）；没有提交的学生返回 null */
function buildSubmission(student) {
  if (student.studentId === '2023004') return null

  const answers = {}
  const files = {} // subId -> [{ path, content }]
  let sectionIndex = 0
  for (const section of paper.sections) {
    for (const question of section.questions) {
      for (const sub of question.subs) {
        if (sub.submit === false) continue
        if (!answersSection(student.studentId, sectionIndex)) continue
        const key = answer.subs[sub.id]
        if (key === undefined) throw new Error(`答案里没有 ${sub.id}`)
        if (sub.answer.kind === 'choice') {
          answers[sub.id] = { kind: 'choice', value: choiceValue(student.studentId, sub.id, key) }
        } else if (sub.answer.kind === 'blank') {
          answers[sub.id] = { kind: 'blank', value: blankValues(student.studentId, key) }
        } else if (sub.answer.kind === 'code') {
          const code = codeAnswer(student.studentId, sub.answer)
          answers[sub.id] = {
            kind: 'code',
            language: code.language,
            entryFile: code.entryFile,
            files: code.files.map((file) => ({
              path: file.path,
              sha256: sha256(text(file.content)),
              size: text(file.content).length,
              role: file.role,
            })),
          }
          files[sub.id] = code.files
        }
      }
    }
    sectionIndex += 1
  }

  const submission = {
    schema: 1,
    contract: 'submission',
    examId: paper.examId,
    paperSha256,
    studentId: student.studentId,
    name: student.name,
    submissionId: randomUUID(),
    startedAt: '2026-11-23T09:00:00+08:00',
    submittedAt: '2026-11-23T10:58:00+08:00',
    reason: 'manual',
    edition: 'release',
    client: { version: '0.1.0', platform: 'win32', engine: '0.2.0', buildAt: '2026-11-23T00:00:00.000Z' },
    policySnapshot: paper.policy ?? {},
    answers,
  }

  const entries = { 'submission.json': text(JSON.stringify(submission, null, 2)) }
  for (const [subId, list] of Object.entries(files)) {
    for (const file of list) entries[`files/${subId}/${file.path}`] = text(file.content)
  }
  return zipSync(entries, { level: 0 })
}

const submissions = new Map()
for (const student of roster) {
  const zip = buildSubmission(student)
  if (zip !== null) submissions.set(student.studentId, zip)
}

if (submissions.size === 0) throw new Error('一个提交都没造出来')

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
      receivedFrom: '2026-11-23T09:00:00+08:00',
      receivedTo: '2026-11-23T10:58:00+08:00',
      studentCount: submissions.size,
      serverVersion: '0.1.0-trial',
      createdAt: at.toISOString(),
    },
    null,
    2,
  ),
)
batchEntries['students.json'] = text(JSON.stringify(roster, null, 2))

const checksums = {}
for (const [studentId, zip] of submissions) {
  batchEntries[`submissions/${studentId}/submission.zip`] = zip
  checksums[`submissions/${studentId}/submission.zip`] = sha256(zip)
}
batchEntries['checksums.json'] = text(JSON.stringify(checksums, null, 2))

const batchName = `${safeFileBase(paper.title, paper.examId)}-batch-${stamp(at)}.zip`
await mkdir(OUT_DIR, { recursive: true })
await writeFile(join(OUT_DIR, batchName), zipSync(batchEntries, { level: 0 }))
await writeFile(join(OUT_DIR, `${safeFileBase(paper.title, paper.examId)}-answer.json`), await readFile(ANSWER_PATH))

console.log('试用批次包已生成：')
console.log(`  批次包  ${join(OUT_DIR, batchName)}`)
console.log(`  答案    ${join(OUT_DIR, `${safeFileBase(paper.title, paper.examId)}-answer.json`)}`)
console.log(`  批次    ${batchId}`)
console.log(`  学生    ${roster.length} 人（提交 ${submissions.size} 人，缺考 1 人）`)
console.log(`  试卷    ${paper.title} · ${paper.sections.length} 段 · sha256 ${paperSha256.slice(0, 12)}…`)
