/**
 * 草稿文件的纯操作：默认文件名、扩展名、原子写。
 *
 * 不依赖 Electron，所以能直接 `node --test`。
 */
import assert from 'node:assert/strict'
import { readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { answerFileName, ensureDraftExtension, paperFileName, suggestDraftFileName, writeTextAtomic } from '../src/draft-file.ts'

let dir = ''

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hust-editor-shell-'))
})

after(async () => {
  if (dir !== '') await rm(dir, { recursive: true, force: true })
})

// ── 默认文件名 ──────────────────────────────────────────

test('文件名：标题原样 + .examdraft.json', () => {
  assert.equal(suggestDraftFileName('2026 春 C 语言期中上机考试'), '2026 春 C 语言期中上机考试.examdraft.json')
})

test('文件名：Windows 非法字符换成下划线', () => {
  assert.equal(suggestDraftFileName('a\\b/c:d*e?f"g<h>i|j'), 'a_b_c_d_e_f_g_h_i_j.examdraft.json')
})

test('文件名：空标题叫「未命名试卷」', () => {
  assert.equal(suggestDraftFileName(''), '未命名试卷.examdraft.json')
  assert.equal(suggestDraftFileName('   '), '未命名试卷.examdraft.json')
})

test('文件名：控制字符换掉，结尾的点和空格不留', () => {
  assert.equal(suggestDraftFileName('第一版\u0007...  '), '第一版_.examdraft.json')
})

test('文件名：Windows 保留名要绕开（CON 带扩展名也打不开）', () => {
  assert.equal(suggestDraftFileName('CON'), '_CON.examdraft.json')
  assert.equal(suggestDraftFileName('lpt1'), '_lpt1.examdraft.json')
})

test('文件名：超长标题截到 120 字，仍带后缀', () => {
  const name = suggestDraftFileName('长'.repeat(300))
  assert.ok(name.endsWith('.examdraft.json'))
  assert.equal(name.length, 120 + '.examdraft.json'.length)
})

// ── 扩展名 ──────────────────────────────────────────────

test('扩展名：已带就不重复加（大小写不敏感）', () => {
  assert.equal(ensureDraftExtension('D:\\卷\\A.examdraft.json'), 'D:\\卷\\A.examdraft.json')
  assert.equal(ensureDraftExtension('D:\\卷\\A.EXAMDRAFT.JSON'), 'D:\\卷\\A.EXAMDRAFT.JSON')
})

test('扩展名：手打 .json 换成 .examdraft.json，不是叠两层', () => {
  assert.equal(ensureDraftExtension('D:\\卷\\A.json'), 'D:\\卷\\A.examdraft.json')
})

test('扩展名：没有扩展名就补上', () => {
  assert.equal(ensureDraftExtension('D:\\卷\\A'), 'D:\\卷\\A.examdraft.json')
})

// ── 交付物文件名 ────────────────────────────────────────

test('交付物文件名：<试卷标题>-paper.json / <试卷标题>-answer.json', () => {
  assert.equal(paperFileName('期中考试', 'exam-20260508-152000'), '期中考试-paper.json')
  assert.equal(answerFileName('期中考试', 'exam-20260508-152000'), '期中考试-answer.json')
})

test('交付物文件名：标题里的非法字符换下划线，空标题用 examId 兜底', () => {
  assert.equal(paperFileName('A/B:C?', 'exam-x'), 'A_B_C_-paper.json')
  assert.equal(answerFileName('   ', 'exam-x'), 'exam-x-answer.json')
  assert.equal(paperFileName('CON', 'exam-x'), '_CON-paper.json')
})

// ── 原子写 ──────────────────────────────────────────────

test('原子写：新文件写入后能原样读回（UTF-8、中文不乱码）', async () => {
  const path = join(dir, 'a.examdraft.json')
  await writeTextAtomic(path, '{"title":"期中考试"}\n')
  assert.equal(await readFile(path, 'utf8'), '{"title":"期中考试"}\n')
})

test('原子写：覆盖已有文件，不留临时文件', async () => {
  const path = join(dir, 'b.examdraft.json')
  await writeFile(path, 'old', 'utf8')
  await writeTextAtomic(path, 'new')

  assert.equal(await readFile(path, 'utf8'), 'new')
  const leftovers = (await readdir(dir)).filter((name) => name.includes('.tmp-'))
  assert.deepEqual(leftovers, [])
})

test('原子写：目标目录不存在 → 抛错，原文件不受影响', async () => {
  await assert.rejects(writeTextAtomic(join(dir, 'missing', 'c.examdraft.json'), 'x'))
  const leftovers = (await readdir(dir)).filter((name) => name.includes('.tmp-'))
  assert.deepEqual(leftovers, [])
})
