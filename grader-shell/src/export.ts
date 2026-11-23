/**
 * 成绩表导出：xlsx（默认）/ csv。
 *
 * 列：学号 / 姓名 / 状态 / 总分 / 各小问得分 / 是否人工调整。
 * 缺考、出错、未判都单独标状态，**不混进 0 分**；总分是最终分（含手动改分）。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import type { ResultsFile, StudentStatus } from '@hust-exam/shared'
import { safeFileBase, stamp } from './file-name.ts'

export type ExportFormat = 'xlsx' | 'csv'

const STATUS_LABEL: Record<StudentStatus, string> = {
  graded: '已判',
  missing: '缺考',
  error: '交卷损坏',
  pending: '未判',
}

interface Table {
  header: string[]
  rows: Array<Array<string | number>>
  scoreColumns: number[]
}

function buildTable(results: ResultsFile): Table {
  const subIds: string[] = []
  const seen = new Set<string>()
  for (const student of results.students) {
    for (const sub of student.subs) {
      if (seen.has(sub.subId)) continue
      seen.add(sub.subId)
      subIds.push(sub.subId)
    }
  }

  const header = ['学号', '姓名', '状态', '总分', ...subIds, '是否人工调整', '备注']
  const scoreColumns = [4, ...subIds.map((_, index) => 5 + index)]
  const rows = results.students.map((student) => {
    const scores = new Map(student.subs.map((sub) => [sub.subId, sub.score]))
    const status =
      student.status === 'error' && student.resolved === true
        ? '交卷损坏（已处理）'
        : STATUS_LABEL[student.status]
    const manual =
      student.manualTotal !== undefined || student.subs.some((sub) => sub.manual === true)
    return [
      student.studentId,
      student.name,
      status,
      student.total,
      ...subIds.map((subId) => scores.get(subId) ?? ''),
      manual ? '是' : '',
      student.error ?? '',
    ]
  })
  return { header, rows, scoreColumns }
}

export async function exportResults(results: ResultsFile, outDir: string, format: ExportFormat): Promise<string> {
  await mkdir(outDir, { recursive: true })
  const base = safeFileBase(results.examTitle ?? results.examId, results.examId)
  const path = join(outDir, `${base}-成绩-${stamp(new Date())}.${format}`)
  const table = buildTable(results)

  if (format === 'csv') {
    const lines = [table.header, ...table.rows].map((row) => row.map(csvCell).join(','))
    await writeFile(path, `\uFEFF${lines.join('\r\n')}\r\n`, 'utf8')
    return path
  }

  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('成绩')
  sheet.addRow(table.header)
  sheet.getRow(1).font = { bold: true }
  for (const row of table.rows) sheet.addRow(row)
  sheet.columns.forEach((column, index) => {
    column.width = index === 1 ? 14 : index === 0 ? 12 : 12
    if (table.scoreColumns.includes(index + 1)) column.numFmt = '0.00'
  })
  sheet.views = [{ state: 'frozen', xSplit: 2, ySplit: 1 }]
  await workbook.xlsx.writeFile(path)
  return path
}

function csvCell(value: string | number): string {
  const text = typeof value === 'number' ? value.toFixed(2) : value
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}
