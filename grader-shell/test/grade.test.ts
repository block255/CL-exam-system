import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import {
  SCHEMA,
  type AnswerFile,
  type Paper,
  type SubmissionPackage,
} from '@hust-exam/shared'
import { GradeEnvironmentError, gradeStudent } from '../src/grade.ts'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const GCC = join(REPO, 'tools', 'mingw', 'bin', 'gcc.exe')
const SKIP = existsSync(GCC) ? false : `缺少工具链 ${GCC}（先跑 scripts\\fetch_tools.ps1）`
const WORK_TMP = join(REPO, '_cache', 'tmp')

const EXAM = 'exam-20261123-0900'
const PROGRAM = '#include <stdio.h>\nint main(void){int a,b;if(scanf("%d %d",&a,&b)!=2)return 1;printf("%d\\n",a+b);return 0;}\n'

const text = (value: string): Uint8Array => new TextEncoder().encode(value)
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

const paper: Paper = {
  schema: SCHEMA.paper,
  contract: 'paper',
  examId: EXAM,
  title: '判题测试卷',
  durationMin: 60,
  sections: [
    {
      id: 's1',
      title: '编程',
      access: 'open',
      questions: [
        {
          id: 'q1',
          title: '加法',
          editor: 'on',
          content: [],
          subs: [
            {
              id: 'q1-1',
              score: 10,
              answer: {
                kind: 'code',
                language: 'c',
                entryFile: 'main.c',
                files: [{ path: 'main.c', content: '#include <stdio.h>\nint main(void){return 0;}\n' }],
              },
            },
          ],
        },
      ],
    },
  ],
}
const paperBytes = text(JSON.stringify(paper))
const paperSha256 = sha256(paperBytes)

const answer: AnswerFile = {
  schema: SCHEMA.answer,
  contract: 'answer',
  examId: EXAM,
  paperSha256,
  subs: {
    'q1-1': {
      kind: 'code',
      questionId: 'q1',
      max: 10,
      language: 'c',
      entryFile: 'main.c',
      timeLimitMs: 1000,
      memoryLimitMb: 256,
      cases: [{ name: 'h1', stdin: '1 2\n', expectedStdout: '3\n', score: 10 }],
    },
  },
}

function submissionZip(): Uint8Array {
  const content = PROGRAM
  const pkg: SubmissionPackage = {
    schema: SCHEMA.submission,
    contract: 'submission',
    examId: EXAM,
    paperSha256,
    studentId: 'S1',
    name: '学生一',
    submissionId: randomUUID(),
    startedAt: '2026-11-23T09:00:00+08:00',
    submittedAt: '2026-11-23T10:00:00+08:00',
    reason: 'manual',
    client: { version: '0.1.0', platform: 'win32', engine: '0.2.0', buildAt: '2026-11-23T00:00:00.000Z' },
    answers: {
      'q1-1': {
        kind: 'code',
        language: 'c',
        entryFile: 'main.c',
        files: [{ path: 'main.c', sha256: sha256(text(content)), size: text(content).length, role: 'editable' }],
      },
    },
  }
  return zipSync(
    { 'submission.json': text(JSON.stringify(pkg)), 'files/q1-1/main.c': text(content) },
    { level: 0 },
  )
}

async function withWorkDir(fn: (dir: string) => Promise<void>): Promise<void> {
  await mkdir(WORK_TMP, { recursive: true })
  const dir = await mkdtemp(join(WORK_TMP, 'grader-grade-'))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

function options(workRoot: string) {
  return {
    toolsRoot: join(REPO, 'tools'),
    languagesDir: join(REPO, 'packages', 'runner-core', 'languages'),
    runtimeDir: join(REPO, 'packages', 'runner-core', 'runtime'),
    installRoot: REPO,
    workRoot,
    timeLimitFallbackMs: 1000,
    memoryFallbackMb: 256,
  }
}

test('gradeStudent：真编译真跑，输出对上 = 满分', { skip: SKIP }, async () => {
  await withWorkDir(async (dir) => {
    const result = await gradeStudent({
      studentId: 'S1',
      name: '学生一',
      submission: submissionZip(),
      paper,
      answer,
      options: options(dir),
    })
    assert.equal(result.status, 'graded')
    assert.equal(result.subs.length, 1)
    const sub = result.subs[0]
    assert.equal(sub?.verdict, 'correct')
    assert.equal(sub?.autoScore, 10)
    assert.equal(result.autoTotal, 10)
    assert.equal(result.total, 10)
  })
})

test('gradeStudent：进度钩子按"小问 1 格 + 用例 1 格"计，编译失败/未作答也补齐', { skip: SKIP }, async () => {
  await withWorkDir(async (dir) => {
    let units = 0
    let subs = 0
    const hooks = {
      onUnit: (value: number) => {
        units += value
      },
      onSubDone: () => {
        subs += 1
      },
    }
    const result = await gradeStudent({
      studentId: 'S1',
      name: '学生一',
      submission: submissionZip(),
      paper,
      answer,
      options: options(dir),
      hooks,
    })
    assert.equal(result.status, 'graded')
    assert.equal(units, 2) // 编程小问 1 格 + 1 条用例 1 格
    assert.equal(subs, 1)
  })
})

test('gradeStudent：没交卷 = missing', async () => {
  await withWorkDir(async (dir) => {
    const result = await gradeStudent({
      studentId: 'S2',
      name: '学生二',
      paper,
      answer,
      options: options(dir),
    })
    assert.equal(result.status, 'missing')
    assert.equal(result.total, 0)
    assert.deepEqual(result.subs, [])
  })
})

test('gradeStudent：提交里 paperSha256 不对 = error', async () => {
  await withWorkDir(async (dir) => {
    const pkg = {
      schema: 1,
      contract: 'submission',
      examId: EXAM,
      paperSha256: 'f'.repeat(64),
      studentId: 'S1',
      name: '学生一',
      submissionId: randomUUID(),
      startedAt: '2026-11-23T09:00:00+08:00',
      submittedAt: '2026-11-23T10:00:00+08:00',
      reason: 'manual',
      client: { version: '0.1.0', platform: 'win32', engine: '0.2.0', buildAt: '2026-11-23T00:00:00.000Z' },
      answers: {},
    }
    const bad = zipSync({ 'submission.json': text(JSON.stringify(pkg)) }, { level: 0 })
    const result = await gradeStudent({
      studentId: 'S1',
      name: '学生一',
      submission: bad,
      paper,
      answer,
      options: options(dir),
    })
    assert.equal(result.status, 'error')
    assert.match(result.error ?? '', /paperSha256/)
    assert.match(result.error ?? '', /交卷文件损坏/)
  })
})

test('gradeStudent：清单里有文件但包里没有 = 交卷文件损坏（学生级）', async () => {
  await withWorkDir(async (dir) => {
    const pkg: SubmissionPackage = {
      schema: SCHEMA.submission,
      contract: 'submission',
      examId: EXAM,
      paperSha256,
      studentId: 'S1',
      name: '学生一',
      submissionId: randomUUID(),
      startedAt: '2026-11-23T09:00:00+08:00',
      submittedAt: '2026-11-23T10:00:00+08:00',
      reason: 'manual',
      client: { version: '0.1.0', platform: 'win32', engine: '0.2.0', buildAt: '2026-11-23T00:00:00.000Z' },
      answers: {
        'q1-1': {
          kind: 'code',
          language: 'c',
          entryFile: 'main.c',
          files: [{ path: 'main.c', sha256: sha256(text(PROGRAM)), size: text(PROGRAM).length, role: 'editable' }],
        },
      },
    }
    const zip = zipSync({ 'submission.json': text(JSON.stringify(pkg)) }, { level: 0 })
    const result = await gradeStudent({
      studentId: 'S1',
      name: '学生一',
      submission: zip,
      paper,
      answer,
      options: options(dir),
    })
    assert.equal(result.status, 'error')
    assert.match(result.error ?? '', /交卷文件损坏/)
    assert.match(result.error ?? '', /缺少文件 main\.c/)
  })
})

test('gradeStudent：学生把工作区删空 = unanswered，不是交卷损坏', async () => {
  await withWorkDir(async (dir) => {
    const pkg: SubmissionPackage = {
      schema: SCHEMA.submission,
      contract: 'submission',
      examId: EXAM,
      paperSha256,
      studentId: 'S1',
      name: '学生一',
      submissionId: randomUUID(),
      startedAt: '2026-11-23T09:00:00+08:00',
      submittedAt: '2026-11-23T10:00:00+08:00',
      reason: 'manual',
      client: { version: '0.1.0', platform: 'win32', engine: '0.2.0', buildAt: '2026-11-23T00:00:00.000Z' },
      answers: { 'q1-1': { kind: 'code', language: 'c', entryFile: 'main.c', files: [] } },
    }
    const zip = zipSync({ 'submission.json': text(JSON.stringify(pkg)) }, { level: 0 })
    let units = 0
    let subs = 0
    const result = await gradeStudent({
      studentId: 'S1',
      name: '学生一',
      submission: zip,
      paper,
      answer,
      options: options(dir),
      hooks: {
        onUnit: (value) => {
          units += value
        },
        onSubDone: () => {
          subs += 1
        },
      },
    })
    assert.equal(result.status, 'graded')
    assert.equal(result.subs[0]?.verdict, 'unanswered')
    assert.equal(result.total, 0)
    // 没作答 = 编译/用例都不跑，但格数照样补齐（1 格小问 + 1 条用例）
    assert.equal(units, 2)
    assert.equal(subs, 1)
  })
})

test('gradeStudent：语言包缺失 = 环境异常（抛 GradeEnvironmentError，不记学生 error）', async () => {
  await withWorkDir(async (dir) => {
    const badOptions = { ...options(dir), languagesDir: join(dir, 'no-languages') }
    await assert.rejects(
      () =>
        gradeStudent({
          studentId: 'S1',
          name: '学生一',
          submission: submissionZip(),
          paper,
          answer,
          options: badOptions,
        }),
      (error: unknown) => error instanceof GradeEnvironmentError && /语言包/.test(error.message),
    )
  })
})
