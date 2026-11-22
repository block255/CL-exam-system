/**
 * 交付快照比对（`产物与校验.md` §4）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isSameDelivery, type Delivery } from '../src/index.ts'

const RECORD: Delivery = {
  paperSha256: 'p1',
  answerSha256: 'a1',
  dir: 'D:\\考试',
  at: '2026-05-08T15:20:00+08:00',
}

test('交付快照：没有记录（第一次导 / 老草稿）→ 放行', () => {
  assert.equal(isSameDelivery(undefined, { paperSha256: 'p1', answerSha256: 'a1' }), true)
})

test('交付快照：两份哈希都和上次一样 → 放行', () => {
  assert.equal(isSameDelivery(RECORD, { paperSha256: 'p1', answerSha256: 'a1' }), true)
})

test('交付快照：试卷变了（答案没变）→ 拦住', () => {
  assert.equal(isSameDelivery(RECORD, { paperSha256: 'p2', answerSha256: 'a1' }), false)
})

test('交付快照：答案变了（试卷没变）→ 拦住', () => {
  assert.equal(isSameDelivery(RECORD, { paperSha256: 'p1', answerSha256: 'a2' }), false)
})
