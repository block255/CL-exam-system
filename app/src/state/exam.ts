/**
 * 考试状态：一道试卷的作答进度。
 *
 * 现在只用 React useReducer 管理（还没引状态库）；数据形状对齐 notes/design/数据契约.md。
 * 关键点：代码题的每道小问有自己的一组文件（workspace/<qid>/），互相隔离。
 */
import { useCallback, useMemo, useReducer } from 'react'
import type { CodeAnswer, Paper, Question, SubQuestion } from '@hust-exam/shared'
import { initialFilePath, isAnswered, isQuestionAnswered as isAnsweredQuestion, type AnswerView } from '@hust-exam/exam-ui'

export interface ExamState {
  paper: Paper
  currentQuestionId: string
  /** 选择题：subId → 选中的选项下标 */
  choiceAnswers: Record<string, number[]>
  /** 填空题：subId → 每个空的值 */
  blankAnswers: Record<string, string[]>
  /** 代码题：subId → path → 内容 */
  codeFiles: Record<string, Record<string, string>>
  /** 当前激活文件：subId → path */
  activeFile: Record<string, string>
  /** 学生是否改过代码（用于"已答"判断，初始代码不算已答） */
  codeTouched: Record<string, boolean>
  /** 标记待复查的题目 */
  marks: Record<string, boolean>
  /** 最近保存时刻（毫秒），null 表示还没保存过 */
  savedAt: number | null
}

export type ExamAction =
  | { type: 'goto'; questionId: string }
  | { type: 'toggleMark'; questionId: string }
  | { type: 'choose'; subId: string; value: number[] }
  | { type: 'fill'; subId: string; index: number; value: string }
  | { type: 'editFile'; subId: string; path: string; content: string }
  | { type: 'setActiveFile'; subId: string; path: string }
  | { type: 'addFile'; subId: string; path: string }
  | { type: 'renameFile'; subId: string; path: string; next: string }
  | { type: 'deleteFile'; subId: string; path: string }
  | { type: 'hydrate'; subId: string; files: Record<string, string>; touched: boolean }
  | { type: 'saved' }

function firstQuestionId(paper: Paper): string {
  for (const section of paper.sections) {
    const q = section.questions[0]
    if (q) return q.id
  }
  return ''
}

export function createInitialState(paper: Paper): ExamState {
  const codeFiles: Record<string, Record<string, string>> = {}
  const activeFile: Record<string, string> = {}

  for (const section of paper.sections) {
    for (const question of section.questions) {
      for (const sub of question.subs) {
        if (sub.answer.kind !== 'code') continue
        const files: Record<string, string> = {}
        for (const f of sub.answer.files) files[f.path] = f.content
        codeFiles[sub.id] = files
        // 默认打开**可编辑**的那个：题目可能把只读入口（main.c）排在第一个
        const first = initialFilePath(sub.answer.files)
        if (first !== undefined) activeFile[sub.id] = first
      }
    }
  }

  return {
    paper,
    currentQuestionId: firstQuestionId(paper),
    choiceAnswers: {},
    blankAnswers: {},
    codeFiles,
    activeFile,
    codeTouched: {},
    marks: {},
    savedAt: null,
  }
}

export function examReducer(state: ExamState, action: ExamAction): ExamState {
  switch (action.type) {
    case 'goto':
      return { ...state, currentQuestionId: action.questionId }

    case 'toggleMark':
      return {
        ...state,
        marks: { ...state.marks, [action.questionId]: !state.marks[action.questionId] },
      }

    case 'choose':
      return {
        ...state,
        choiceAnswers: { ...state.choiceAnswers, [action.subId]: action.value },
      }

    case 'fill': {
      const prev = state.blankAnswers[action.subId] ?? []
      const next = [...prev]
      next[action.index] = action.value
      return { ...state, blankAnswers: { ...state.blankAnswers, [action.subId]: next } }
    }

    case 'editFile': {
      const subFiles = state.codeFiles[action.subId] ?? {}
      return {
        ...state,
        codeFiles: {
          ...state.codeFiles,
          [action.subId]: { ...subFiles, [action.path]: action.content },
        },
        codeTouched: { ...state.codeTouched, [action.subId]: true },
      }
    }

    case 'setActiveFile':
      return {
        ...state,
        activeFile: { ...state.activeFile, [action.subId]: action.path },
      }

    case 'addFile': {
      const files = state.codeFiles[action.subId] ?? {}
      if (files[action.path] !== undefined) return state
      return {
        ...state,
        codeFiles: { ...state.codeFiles, [action.subId]: { ...files, [action.path]: '' } },
        activeFile: { ...state.activeFile, [action.subId]: action.path },
        codeTouched: { ...state.codeTouched, [action.subId]: true },
      }
    }

    case 'renameFile': {
      const files = state.codeFiles[action.subId] ?? {}
      if (files[action.path] === undefined || files[action.next] !== undefined) return state
      if (action.path === action.next) return state
      const next: Record<string, string> = {}
      for (const [path, content] of Object.entries(files)) {
        next[path === action.path ? action.next : path] = content
      }
      const wasActive = state.activeFile[action.subId] === action.path
      return {
        ...state,
        codeFiles: { ...state.codeFiles, [action.subId]: next },
        activeFile: wasActive
          ? { ...state.activeFile, [action.subId]: action.next }
          : state.activeFile,
      }
    }

    case 'deleteFile': {
      const files = state.codeFiles[action.subId] ?? {}
      if (files[action.path] === undefined) return state
      const next = { ...files }
      delete next[action.path]
      const remaining = Object.keys(next)
      const wasActive = state.activeFile[action.subId] === action.path
      return {
        ...state,
        codeFiles: { ...state.codeFiles, [action.subId]: next },
        activeFile: wasActive
          ? { ...state.activeFile, [action.subId]: remaining[0] ?? '' }
          : state.activeFile,
      }
    }


    case 'hydrate': {
      // 从磁盘存档恢复这一题（只在没编辑过时调用）
      const next = { ...state, codeFiles: { ...state.codeFiles, [action.subId]: { ...action.files } } }
      if (state.activeFile[action.subId] === undefined) {
        const first = Object.keys(action.files)[0]
        if (first !== undefined) next.activeFile = { ...state.activeFile, [action.subId]: first }
      }
      if (action.touched) next.codeTouched = { ...state.codeTouched, [action.subId]: true }
      return next
    }

    case 'saved':
      return { ...state, savedAt: Date.now() }

    default:
      return state
  }
}

// ── 选择器 ────────────────────────────────────────────

/** 展开所有小问，带上所属题目。 */
export function flattenSubs(paper: Paper): Array<{ question: Question; sub: SubQuestion }> {
  const out: Array<{ question: Question; sub: SubQuestion }> = []
  for (const section of paper.sections) {
    for (const question of section.questions) {
      for (const sub of question.subs) out.push({ question, sub })
    }
  }
  return out
}

/**
 * 投影成 exam-ui 认识的窄答案视图。
 *
 * 渲染组件（可能装在编辑器里）不该知道 ExamState 长什么样，
 * 只给它"每个小问现在填了什么"。
 */
export function answerViewOf(state: ExamState): AnswerView {
  return {
    choices: state.choiceAnswers,
    blanks: state.blankAnswers,
    codeTouched: state.codeTouched,
  }
}

/** 某小问是否已作答。判断逻辑只有一份，在 exam-ui 里。 */
export function isSubAnswered(state: ExamState, sub: SubQuestion): boolean {
  return isAnswered(sub, answerViewOf(state))
}

/** 某题是否全部小问都已作答。草稿抽屉（`submit: false`）不是作答项，不算。 */
export function isQuestionAnswered(state: ExamState, question: Question): boolean {
  return isAnsweredQuestion(question.subs, answerViewOf(state))
}

/** 作答进度统计。 */
export function progressOf(state: ExamState): { answered: number; total: number } {
  const all = state.paper.sections.flatMap((s) => s.questions)
  const answered = all.filter((q) => isQuestionAnswered(state, q)).length
  return { answered, total: all.length }
}

/**
 * 取某题里的代码小问（目前一道题最多一个编程小问）。
 *
 * `submit: false` 的那种是**草稿抽屉**（半开卷）：只有 `policy.drawer` 开着才认它。
 * 关掉时整条忽略——不渲染、不建工作区、不起语言服务（自动存档也就跟着不写盘）。
 */
export function codeSubOf(question: Question, drawerOn = false): { sub: SubQuestion; answer: CodeAnswer } | null {
  for (const sub of question.subs) {
    if (sub.answer.kind !== 'code') continue
    if (sub.submit === false && !drawerOn) continue
    return { sub, answer: sub.answer }
  }
  return null
}

/**
 * 题目是否显示编辑器。
 *
 * - 真编程小问：题目声明 `editor: "on"` 就算；
 * - 抽屉：还得**展开**才占右栏——收起时界面回到"没有编辑器"的样子，只多一个抽屉按钮。
 */
export function questionUsesEditor(
  question: Question,
  opts: { drawerOn?: boolean; drawerOpen?: boolean } = {},
): boolean {
  const found = codeSubOf(question, opts.drawerOn === true)
  if (found === null) return false
  if (found.sub.submit === false) return opts.drawerOpen === true
  return question.editor === 'on'
}

// ── Hook ──────────────────────────────────────────────

export function useExam(paper: Paper) {
  const [state, dispatch] = useReducer(examReducer, paper, createInitialState)

  const current = useMemo(() => {
    for (const section of paper.sections) {
      for (const question of section.questions) {
        if (question.id === state.currentQuestionId) return { section, question }
      }
    }
    return null
  }, [paper, state.currentQuestionId])

  const goto = useCallback((questionId: string) => dispatch({ type: 'goto', questionId }), [])
  const toggleMark = useCallback((questionId: string) => dispatch({ type: 'toggleMark', questionId }), [])
  const choose = useCallback((subId: string, value: number[]) => dispatch({ type: 'choose', subId, value }), [])
  const fill = useCallback(
    (subId: string, index: number, value: string) => dispatch({ type: 'fill', subId, index, value }),
    [],
  )
  const editFile = useCallback(
    (subId: string, path: string, content: string) => dispatch({ type: 'editFile', subId, path, content }),
    [],
  )
  const setActiveFile = useCallback((subId: string, path: string) => dispatch({ type: 'setActiveFile', subId, path }), [])
  const addFile = useCallback((subId: string, path: string) => dispatch({ type: 'addFile', subId, path }), [])
  const renameFile = useCallback(
    (subId: string, path: string, next: string) => dispatch({ type: 'renameFile', subId, path, next }),
    [],
  )
  const deleteFile = useCallback((subId: string, path: string) => dispatch({ type: 'deleteFile', subId, path }), [])
  const hydrate = useCallback(
    (subId: string, files: Record<string, string>, touched: boolean) =>
      dispatch({ type: 'hydrate', subId, files, touched }),
    [],
  )
  const markSaved = useCallback(() => dispatch({ type: 'saved' }), [])

  return {
    state,
    current,
    goto,
    toggleMark,
    choose,
    fill,
    editFile,
    setActiveFile,
    addFile,
    renameFile,
    deleteFile,
    hydrate,
    markSaved,
  }
}
