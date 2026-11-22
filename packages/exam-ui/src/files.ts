/**
 * 文件的纯规则（不碰 JSX，Node 能直接测）。
 *
 * 为什么单独一条：**进题时默认打开哪个文件**客户端和编辑器预览必须一致，
 * 而且它踩过一次——题目把只读的入口文件（`main.c`）排在 `files[0]`，
 * 学生进题落在只读文件上，要点一下才能到要写的 `util.c`（2026-11-22 手测）。
 */
import type { SourceFile } from '@hust-exam/shared'

/** 第一个**可编辑**文件；全只读（纯阅读题）时退回第一个文件。 */
export function initialFilePath(files: readonly SourceFile[]): string | undefined {
  const editable = files.find((file) => file.role !== 'readonly')
  return (editable ?? files[0])?.path
}
