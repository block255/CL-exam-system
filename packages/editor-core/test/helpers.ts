import {
  addQuestion,
  addSub,
  newDraft,
  setQuestionScore,
  updateQuestion,
  updateSub,
  type PaperDraft,
} from '../src/index.ts'

/** 一份能过校验的最小卷：一道选择题 + 一道编程题（含可见/不展示用例、只读文件） */
export function validDraft(): PaperDraft {
  let draft = newDraft({ title: 'T' })

  draft = addQuestion(draft, 'part-a')
  draft = updateQuestion(draft, 'q1', (question) => ({
    ...question,
    title: '输出',
    content: [{ kind: 'text', md: '下列程序的输出是：' }],
  }))
  draft = addSub(draft, 'q1', 'choice')
  draft = updateSub(draft, 'q1-1', (sub) => ({
    ...sub,
    spec: { kind: 'choice', multiple: false, options: ['1', '2'] },
    key: { kind: 'choice', correct: [1] },
  }))
  draft = setQuestionScore(draft, 'q1', 4)

  draft = addQuestion(draft, 'part-b')
  draft = updateQuestion(draft, 'q2', (question) => ({
    ...question,
    title: '统计',
    content: [{ kind: 'text', md: '实现 count_upper。' }],
  }))
  draft = addSub(draft, 'q2', 'code')
  draft = updateSub(draft, 'q2-1', (sub) => {
    if (sub.spec.kind !== 'code') return sub
    return {
      ...sub,
      prompt: '在右侧编辑器中完成',
      spec: {
        ...sub.spec,
        files: [
          { path: 'main.c', content: 'int main(void){return 0;}', role: 'editable' },
          { path: 'util.h', content: '#pragma once', role: 'readonly' },
        ],
        timeLimitMs: 10_000,
        judgeTimeLimitMs: 10_000,
        memoryLimitMb: 512,
        cases: [
          { name: '样例 1', stdin: 'ABC\n', expectedStdout: '3\n', visible: true },
          { name: 'h1', stdin: '\n', expectedStdout: '0\n', visible: false },
        ],
      },
    }
  })
  draft = setQuestionScore(draft, 'q2', 20)

  return draft
}
