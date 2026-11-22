/**
 * 界面预览用的示例卷（只在页面上用，不进任何产物）。
 *
 * 覆盖三种主体：选择题（题干 + 代码块）、填空题（2 空、每空一个答案）、
 * 编程题（带一个"前菜"选择题小问、只读 main.c、学生写 count_upper.c、
 * 2 条展示用例 + 2 条不展示用例、一份参考解）。
 */
import {
  addQuestionOfType,
  addSub,
  newDraft,
  setQuestionScore,
  updateQuestion,
  updateSub,
  type PaperDraft,
} from '@hust-exam/editor-core'

// 题给的只读 main.c 与示例参考解（参考解只存草稿、不导出；正式版不会用示例卷）
const MAIN_C =
  '#include <stdio.h>\n#include "util.h"\n\nint main(void) {\n    char s[256];\n    if (scanf("%255s", s) != 1) return 0;\n    printf("%d\\n", count_upper(s));\n    return 0;\n}\n'
const UTIL_H = '#pragma once\nint count_upper(const char *s);\n'
const COUNT_UPPER_C =
  '#include "util.h"\n\nint count_upper(const char *s) {\n    int n = 0;\n    for (; *s != \'\\0\'; ++s) {\n        if (*s >= \'A\' && *s <= \'Z\') ++n;\n    }\n    return n;\n}\n'

export function demoDraft(): PaperDraft {
  let draft = newDraft({ title: '2026 春 C 语言期中上机考试', durationMin: 120 })

  // 第 1 题：选择题（题干：一句文本 + 一个代码块）
  draft = addQuestionOfType(draft, 'part-a', 'choice')
  draft = updateQuestion(draft, 'q1', (question) => ({
    ...question,
    title: '程序输出',
    content: [
      { kind: 'text', md: '下列程序的输出是：' },
      {
        kind: 'code',
        language: 'c',
        readonly: true,
        source: '#include <stdio.h>\nint main(void){ int a = 1; printf("%d", a++ + a); }',
      },
    ],
  }))
  draft = updateSub(draft, 'q1-1', (sub) => ({
    ...sub,
    spec: { kind: 'choice', multiple: false, options: ['1', '2', '3', '未定义'] },
    key: { kind: 'choice', correct: [1] },
  }))
  draft = setQuestionScore(draft, 'q1', 20)

  // 第 2 题：填空题（2 空，每空一个答案）
  draft = addQuestionOfType(draft, 'part-a', 'blank')
  draft = updateQuestion(draft, 'q2', (question) => ({
    ...question,
    title: '数组求和',
    content: [{ kind: 'text', md: '下列程序的输出是 ____，时间复杂度是 ____。' }],
  }))
  draft = updateSub(draft, 'q2-1', (sub) => ({
    ...sub,
    spec: { kind: 'blank', blanks: 2 },
    key: {
      kind: 'blank',
      blanks: [{ answer: '15' }, { answer: 'O(n)' }],
      normalize: ['trim', 'ignoreCase'],
    },
  }))
  draft = setQuestionScore(draft, 'q2', 20)

  // 第 3 题：编程题（先加前菜，再把编程主体填成示例）
  draft = addQuestionOfType(draft, 'part-b', 'code')
  draft = updateQuestion(draft, 'q3', (question) => ({
    ...question,
    title: '统计大写字母',
    content: [
      {
        kind: 'text',
        md: '实现 `int count_upper(const char *s)`，返回字符串里大写字母的个数。',
      },
    ],
  }))
  draft = addSub(draft, 'q3', 'choice')
  draft = updateSub(draft, 'q3-2', (sub) => ({
    ...sub,
    prompt: '程序里 count_upper("ABc") 返回什么？',
    spec: { kind: 'choice', multiple: false, options: ['1', '2', '3'] },
    key: { kind: 'choice', correct: [1] },
  }))
  draft = updateSub(draft, 'q3-1', (sub) => {
    if (sub.spec.kind !== 'code') return sub
    return {
      ...sub,
      spec: {
        ...sub.spec,
        language: 'c',
        entryFile: 'main.c',
        files: [
          { path: 'main.c', content: MAIN_C, role: 'readonly' },
          { path: 'util.h', content: UTIL_H, role: 'readonly' },
          { path: 'count_upper.c', content: '', role: 'editable' },
        ],
        cases: [
          { name: '样例 1', stdin: 'AbC123dE\n', expectedStdout: '3\n', visible: true },
          { name: '样例 2', stdin: 'hello\n', expectedStdout: '0\n', visible: true },
          { name: '用例 3', stdin: '\n', expectedStdout: '', visible: false },
          { name: '用例 4', stdin: 'aA1Bb\n', expectedStdout: '2\n', visible: false },
        ],
        reference: {
          entryFile: 'main.c',
          files: [
            { path: 'main.c', content: MAIN_C, role: 'editable' },
            { path: 'util.h', content: UTIL_H, role: 'editable' },
            { path: 'count_upper.c', content: COUNT_UPPER_C, role: 'editable' },
          ],
        },
      },
    }
  })
  draft = setQuestionScore(draft, 'q3', 60)

  return draft
}
