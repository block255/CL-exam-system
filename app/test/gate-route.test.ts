/**
 * 门控路由（`app/src/gate/route.ts`）。
 *
 * 一条最容易错的规则就藏在这里：**想进 gate 段本身也要先过这道门**。
 * 只查"目标之前"（`<`）会让"直接点 gate 段里的题"绕过 gate 页，这组测试专门钉它。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  firstQuestionOf,
  isLockedQuestion,
  pendingGate,
  sectionOfQuestion,
  sectionsLockedBy,
} from '../src/gate/route.ts'
import type { Paper } from '@hust-exam/shared'

const question = (id: string) => ({ id, editor: 'on' as const, content: [], subs: [] })

const PAPER = {
  schema: 2,
  contract: 'paper',
  examId: 'e1',
  title: 't',
  durationMin: 120,
  sections: [
    { id: 'part-a', title: '一、选择与填空', access: 'open', questions: [question('q1'), question('q2')] },
    { id: 'part-b', title: '二、程序阅读', access: 'gate', questions: [question('q3')] },
    { id: 'part-c', title: '三、编程题', access: 'gate', questions: [question('q4'), question('q5')] },
  ],
} as unknown as Paper

test('第一段（open）里的题：不用过门', () => {
  assert.equal(pendingGate(PAPER, 'q1', []), null)
  assert.equal(pendingGate(PAPER, 'q2', []), null)
})

test('gate 段里的题：进这一段本身就要过门（不是只查"它前面的段"）', () => {
  const gate = pendingGate(PAPER, 'q3', [])
  assert.equal(gate?.section.id, 'part-b')
})

test('前面有多个未通过的 gate：路由到最靠前的那个', () => {
  const gate = pendingGate(PAPER, 'q4', [])
  assert.equal(gate?.section.id, 'part-b', '应该先去 part-b，不是 part-c')
  assert.equal(gate?.index, 1)
})

test('通过 part-b 之后：part-c 的题指向 part-c，part-b 自己的题放行', () => {
  assert.equal(pendingGate(PAPER, 'q3', ['part-b']), null)
  assert.equal(pendingGate(PAPER, 'q4', ['part-b'])?.section.id, 'part-c')
})

test('两个都通过：全卷自由', () => {
  for (const id of ['q1', 'q2', 'q3', 'q4', 'q5']) {
    assert.equal(pendingGate(PAPER, id, ['part-b', 'part-c']), null, `${id} 不该再被拦`)
  }
})

test('不存在的题：不拦（由上层报"没有这道题"）', () => {
  assert.equal(pendingGate(PAPER, 'q999', []), null)
})

test('通过一个 gate 锁住的是它前面的全部区段', () => {
  assert.deepEqual(sectionsLockedBy(PAPER, 'part-b'), ['part-a'])
  assert.deepEqual(sectionsLockedBy(PAPER, 'part-c'), ['part-a', 'part-b'])
  assert.deepEqual(sectionsLockedBy(PAPER, 'part-a'), [])
})

test('锁定判定：锁住的段里任何题都算锁住', () => {
  assert.equal(isLockedQuestion(PAPER, 'q2', ['part-a']), true)
  assert.equal(isLockedQuestion(PAPER, 'q3', ['part-a']), false)
  assert.equal(isLockedQuestion(PAPER, 'q2', []), false)
})

test('区段查找与"该段第一题"', () => {
  assert.equal(sectionOfQuestion(PAPER, 'q4')?.section.id, 'part-c')
  assert.equal(sectionOfQuestion(PAPER, 'q999'), null)
  assert.equal(firstQuestionOf(PAPER.sections[2]!), 'q4')
})
