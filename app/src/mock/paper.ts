/**
 * 模拟试卷：服务端还没影，先用它把界面跑通。
 *
 * 结构严格按 notes/design/契约/试卷格式.md —— 换成真接口时，
 * 只要服务端吐同样结构，界面不用改。
 *
 * 开考/结束时刻按"当前时间"算，这样示例卷永远在可考状态。
 */
import type { Paper, Student } from '@hust-exam/shared'

const now = Date.now()
/** 30 分钟前开考；90 分钟后结束 */
const START_AT = new Date(now - 30 * 60_000).toISOString()
const END_AT = new Date(now + 90 * 60_000).toISOString()

export const mockStudent: Student = {
  studentId: 'U202612345',
  name: '张三',
}

export const mockPaper: Paper = {
  schema: 1,
  contract: 'paper',
  examId: 'demo-2026-spring-c-mid',
  title: '2026 春 C 语言期中上机考试',
  startAt: START_AT,
  endAt: END_AT,
  policy: {
    compile: true,
    run: true,
    test: true,
    hint: false,
    completion: false,
    paste: false,
    debug: false,
    drawer: false,
    diagnostics: 'all',
    diff: 'detail',
    languages: ['c'],
  },
  sections: [
    {
      id: 'part-a',
      title: '一、选择与填空',
      access: 'open',
      questions: [
        {
          id: 'q1',
          score: 2,
          editor: 'off',
          content: [
            { kind: 'text', md: '下列程序的输出是：' },
            {
              kind: 'code',
              language: 'c',
              readonly: true,
              source: '#include <stdio.h>\n\nint main(void) {\n    int a = 3, b = 4;\n    printf("%d", a + b);\n    return 0;\n}',
            },
          ],
          subs: [
            {
              id: 'q1-1',
              score: 2,
              answer: { kind: 'choice', multiple: false, options: ['34', '7', '12', '编译错误'] },
            },
          ],
        },
        {
          id: 'q2',
          score: 4,
          editor: 'off',
          content: [
            { kind: 'text', md: '阅读下面的程序，填写运行结果（两个空）。' },
            {
              kind: 'code',
              language: 'c',
              readonly: true,
              source: '#include <stdio.h>\n\nint main(void) {\n    int i;\n    int s = 0;\n    for (i = 1; i <= 5; i++) {\n        if (i % 2 == 0) continue;\n        s += i;\n    }\n    printf("%d %d\\n", i, s);\n    return 0;\n}',
            },
          ],
          subs: [
            {
              id: 'q2-1',
              prompt: '参数 i 循环结束后的值：',
              score: 2,
              answer: { kind: 'blank', blanks: 1, maxLength: 16 },
            },
            {
              id: 'q2-2',
              prompt: '变量 s 的最终值：',
              score: 2,
              answer: { kind: 'blank', blanks: 1, maxLength: 16 },
            },
          ],
        },
      ],
    },
    {
      id: 'part-b',
      title: '二、编程题',
      access: 'open',
      questions: [
        {
          id: 'q3',
          title: '统计大写字母',
          score: 20,
          editor: 'on',
          content: [
            {
              kind: 'text',
              md: '实现函数 `int count_upper(const char *s)`，返回字符串中大写字母的个数，并在 `main` 中读入一行文本后输出结果。',
            },
            { kind: 'text', md: '样例输入：`AbC123dE`，样例输出：`3`。' },
          ],
          subs: [
            {
              id: 'q3-1',
              score: 20,
              answer: {
                kind: 'code',
                language: 'c',
                entryFile: 'main.c',
                compileArgs: ['-std=c11', '-Wall'],
                files: [
                  {
                    path: 'main.c',
                    content:
                      '#include <stdio.h>\n#include "util.h"\n\nint main(void) {\n    char buf[256];\n    if (scanf("%255s", buf) != 1) return 0;\n    printf("%d\\n", count_upper(buf));\n    return 0;\n}\n',
                  },
                  {
                    path: 'util.h',
                    content: '#pragma once\n\nint count_upper(const char *s);\n',
                    role: 'readonly',
                  },
                  {
                    path: 'util.c',
                    content:
                      '#include "util.h"\n\nint count_upper(const char *s)\n{\n    /* TODO: 统计 s 里大写字母的个数 */\n    return 0;\n}\n',
                  },
                ],
                presets: [
                  { name: '样例 1', stdin: 'AbC123dE\n', expectedStdout: '3\n' },
                  { name: '样例 2', stdin: 'hello\n', expectedStdout: '0\n' },
                ],
              },
            },
          ],
        },
      ],
    },
  ],
}
