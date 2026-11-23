/**
 * 学生行状态与底栏进度文字（界面规格 §3.2 / §3.5）。
 *
 * 守的是两条容易退化的行为：
 *  - 本轮**正在判**的那个学生显示 `◐`，判完立刻回到 `●`（G3）；
 *  - 批改刚起步、还没有第一条进度时，底栏说明"正在准备批改"，不停在光秃秃的 `学生 0/N`（G4）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gradingFooterText } from '../src/footer.ts'
import { studentStatusText, studentSymbol } from '../src/students.ts'

test('学生行符号：已判 / 缺考 / 交卷损坏 / 待判', () => {
  assert.equal(studentSymbol('graded', false), '●')
  assert.equal(studentSymbol('missing', false), '○')
  assert.equal(studentSymbol('error', false), '!')
  assert.equal(studentSymbol('pending', false), '…')
})

test('学生行符号：本轮正在判的显示 ◐（已判过的也一样，重判时它手里有旧结果）', () => {
  assert.equal(studentSymbol('pending', true), '◐')
  assert.equal(studentSymbol('graded', true), '◐')
  assert.equal(studentSymbol('missing', true), '◐')
})

test('学生行文字：正在判时写"判题中"，判完回到该状态自己的文字', () => {
  assert.equal(studentStatusText('pending', true), '判题中')
  assert.equal(studentStatusText('graded', true), '判题中')
  assert.equal(studentStatusText('pending', false), '待判')
  assert.equal(studentStatusText('graded', false), '已判')
  assert.equal(studentStatusText('error', false), '交卷损坏')
})

test('底栏：批改中还没有第一条进度 → 正在准备批改', () => {
  assert.equal(
    gradingFooterText({ gradedCount: 0, totalCount: 48, progress: null }),
    '学生 0/48 · 正在准备批改…',
  )
})

test('底栏：有进度后显示学号、小问与该生小问进度', () => {
  assert.equal(
    gradingFooterText({
      gradedCount: 3,
      totalCount: 48,
      progress: { studentId: '2023001', subId: 'q3-1', studentDoneSubs: 5, studentTotalSubs: 21 },
    }),
    '学生 3/48 · 当前 2023001 q3-1 · 5/21',
  )
})

test('底栏：学生的 0 个小问（还没读到题）也按"准备中"算，不显示 0/0', () => {
  assert.equal(
    gradingFooterText({
      gradedCount: 0,
      totalCount: 4,
      progress: { studentId: '2023001', subId: 'q1-1', studentDoneSubs: 0, studentTotalSubs: 0 },
    }),
    '学生 0/4 · 正在准备批改…',
  )
})
