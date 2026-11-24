import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { SCHEMA, type AnswerFile } from '@hust-exam/shared'
import { requiredLanguages, runPreflight } from '../src/preflight.ts'

const answer: AnswerFile = {
  schema: SCHEMA.answer,
  contract: 'answer',
  examId: 'exam-1',
  paperSha256: 'a'.repeat(64),
  subs: {
    'q1-1': {
      kind: 'code',
      questionId: 'q1',
      max: 10,
      language: 'c',
      entryFile: 'main.c',
      cases: [{ name: 'h1', stdin: '', expectedStdout: '', score: 10 }],
    },
    'q2-1': {
      kind: 'code',
      questionId: 'q2',
      max: 10,
      language: 'c',
      entryFile: 'main.c',
      cases: [{ name: 'h1', stdin: '', expectedStdout: '', score: 10 }],
    },
    'q3-1': { kind: 'choice', questionId: 'q3', max: 5, correct: [0] },
  },
}

test('requiredLanguages：去重、排序，只取 code 小问', () => {
  assert.deepEqual(requiredLanguages(answer), ['c'])
})

test('runPreflight：语言包目录是空的 → 拦住并说明缺哪门语言', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grader-preflight-'))
  try {
    const result = await runPreflight({
      answer,
      paths: {
        toolsRoot: join(dir, 'tools'),
        languagesDir: join(dir, 'languages'),
        runtimeDir: join(dir, 'runtime'),
        installRoot: dir,
      },
      dataRoot: dir,
      batchId: 'exam-1-20261123-1940',
    })
    assert.equal(result.ok, false)
    assert.ok(result.issues.some((item) => item.code === 'language-missing' && /c/.test(item.message)))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('runPreflight：沙箱没起来 → 拦住并写明原因（不降级）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grader-preflight-sandbox-'))
  try {
    const result = await runPreflight({
      answer,
      paths: {
        toolsRoot: join(dir, 'tools'),
        languagesDir: join(dir, 'languages'),
        runtimeDir: join(dir, 'runtime'),
        installRoot: dir,
      },
      dataRoot: dir,
      batchId: 'exam-1-20261123-1940',
      sandbox: { host: null, sid: null, reason: '容器宿主起不来（测试）' },
    })
    assert.equal(result.ok, false)
    assert.ok(result.issues.some((item) => item.code === 'sandbox' && /容器宿主起不来/.test(item.message)))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('runPreflight：容器写不了自己的 TEMP → 拦住（这不是学生的问题）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grader-preflight-temp-'))
  try {
    const result = await runPreflight({
      answer,
      paths: {
        toolsRoot: join(dir, 'tools'),
        languagesDir: join(dir, 'languages'),
        runtimeDir: join(dir, 'runtime'),
        installRoot: dir,
      },
      dataRoot: dir,
      batchId: 'exam-1-20261123-1940',
      sandbox: {
        host: 'runner-host.exe',
        sid: 'S-1-15-2-1',
        reason: '已启用',
        temp: { ok: false, reason: 'Permission denied' },
      },
    })
    assert.equal(result.ok, false)
    assert.ok(
      result.issues.some((item) => item.code === 'sandbox-temp' && /Permission denied/.test(item.message)),
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
