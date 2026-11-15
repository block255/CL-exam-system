/**
 * 名单导入：把老师从教务拿到的表格读成学生列表。
 *
 * 支持的格式与规则见 `服务端/管理端.md` §13。三条界线：
 *
 * 1. **老师的原始文件只读**——这里只 `readFile`，绝不写回。
 * 2. **不产生中间文件**——解析结果都在内存里，调用方点「确定」之后才落 `students.json`。
 * 3. **不替老师做决定**——密码列缺了就报错，不偷偷用学号兜底。
 */
import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { decodeCsv, parseCsv, sniffDelimiter, type CsvEncoding } from './csv.ts'
import {
  buildStudents,
  findHeaderRow,
  guessRoles,
  type RosterRole,
  type RosterStudent,
} from './detect.ts'
import { readXlsx } from './xlsx.ts'

export type { RosterRole, RosterStudent } from './detect.ts'
export { buildStudents, fillPasswordWithId, findHeaderRow, guessRoles, roleOfHeader } from './detect.ts'
export { decodeCsv, parseCsv, sniffDelimiter } from './csv.ts'

export type RosterFormat = 'xlsx' | 'csv' | 'json'

export interface RosterImport {
  /** 文件名（不含目录）——摘要行要显示它 */
  file: string
  format: RosterFormat
  /** 用了哪张工作表（只有 xlsx 有）*/
  sheet: string | null
  /** 文件里一共几张表（不止一张时要提醒老师）*/
  sheetCount: number
  /** 只有 csv 才有意义 */
  encoding: CsvEncoding | null
  /** 表头在 `rows` 里的下标；`-1` = 没识别到表头 */
  headerRow: number
  /** 每列的名字：有表头用表头文字，没有就用 A / B / C */
  headers: string[]
  roles: RosterRole[]
  /** 数据行（已去掉表头之前的行与全空行）*/
  rows: string[][]
  /** `rows[0]` 在文件里是第几行（1 基），错误信息用它 */
  firstRowNumber: number
  students: RosterStudent[]
  errors: string[]
  warnings: string[]
}

/** 列名：有表头用表头文字，没有就给字母 */
function columnLabels(header: readonly string[] | null, width: number): string[] {
  const out: string[] = []
  for (let col = 0; col < width; col += 1) {
    const text = (header?.[col] ?? '').trim()
    out.push(text !== '' ? text : columnLetter(col))
  }
  return out
}

/** 0 → A，25 → Z，26 → AA */
function columnLetter(index: number): string {
  let n = index
  let out = ''
  do {
    out = String.fromCharCode(65 + (n % 26)) + out
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return out
}

function emptyRow(row: readonly string[]): boolean {
  return row.every((cell) => cell.trim() === '')
}

/**
 * 读一个名单文件。
 *
 * 抛错的只有"根本打不开/格式不支持"这类；**内容问题走 `errors` 返回**，
 * 因为界面要把它们列在预览里，而不是弹一个红框了事。
 */
export async function importRosterFile(path: string): Promise<RosterImport> {
  const file = basename(path)
  const ext = extname(path).toLowerCase()

  let table: { rows: string[][]; sheet: string | null; sheetCount: number; encoding: CsvEncoding | null }
  let format: RosterFormat
  const warnings: string[] = []

  if (ext === '.xlsx') {
    format = 'xlsx'
    const sheets = await readXlsx(path)
    if (sheets.length === 0) throw new Error('这个 xlsx 里没有工作表')
    const first = sheets[0]
    if (first === undefined) throw new Error('这个 xlsx 里没有工作表')
    table = { rows: first.rows, sheet: first.name, sheetCount: sheets.length, encoding: null }
    if (sheets.length > 1) {
      warnings.push(`文件里有 ${sheets.length} 张工作表，只读了「${first.name}」`)
    }
  } else if (ext === '.csv') {
    format = 'csv'
    const bytes = await readFile(path)
    const decoded = decodeCsv(bytes)
    const delimiter = sniffDelimiter(decoded.text)
    table = { rows: parseCsv(decoded.text, delimiter), sheet: null, sheetCount: 0, encoding: decoded.encoding }
    if (decoded.encoding === 'gb18030') warnings.push('按 GB18030 解码（Excel 存的 CSV 默认是这个编码）')
  } else if (ext === '.json') {
    format = 'json'
    table = { rows: readRosterJson(await readFile(path, 'utf8')), sheet: null, sheetCount: 0, encoding: 'utf-8' }
  } else {
    throw new Error(`不支持 ${ext === '' ? '这个' : ext} 文件；请用 .xlsx / .csv，老格式 .xls 请另存为 xlsx`)
  }

  const allRows = table.rows.filter((row) => !emptyRow(row))
  const headerRow = findHeaderRow(allRows)
  const headerTexts = headerRow >= 0 ? (allRows[headerRow] ?? []) : null
  const dataRows = headerRow >= 0 ? allRows.slice(headerRow + 1).filter((row) => !emptyRow(row)) : allRows
  const firstRowNumber = headerRow >= 0 ? headerRow + 2 : 1

  const roles = guessRoles(headerTexts, dataRows)
  const width = Math.max(headerTexts?.length ?? 0, ...dataRows.map((row) => row.length), roles.length, 1)
  const headers = columnLabels(headerTexts, width)

  const built = buildStudents({ rows: dataRows, roles, firstRowNumber })

  return {
    file,
    format,
    sheet: table.sheet,
    sheetCount: table.sheetCount,
    encoding: table.encoding,
    headerRow,
    headers,
    roles,
    rows: dataRows,
    firstRowNumber,
    students: built.students,
    errors: built.errors,
    warnings: [...warnings, ...built.warnings],
  }
}

/**
 * `students.json` 也当成一张表读：这样界面上只有一条渲染路径。
 *
 * 认两种形状：`{"students":[…]}`（我们自己的格式）与裸数组（手工写的）。
 */
function readRosterJson(text: string): string[][] {
  const stripped = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  let parsed: unknown
  try {
    parsed = JSON.parse(stripped)
  } catch (err) {
    throw new Error(`名单不是合法 JSON：${(err as Error).message}`)
  }

  const list = Array.isArray(parsed)
    ? parsed
    : (parsed as { students?: unknown }).students
  if (!Array.isArray(list)) throw new Error('名单里找不到 students 数组')

  const rows: string[][] = [['学号', '姓名', '密码']]
  for (const raw of list) {
    const item = raw as { studentId?: unknown; name?: unknown; password?: unknown }
    rows.push([
      String(item.studentId ?? '').trim(),
      String(item.name ?? '').trim(),
      String(item.password ?? '').trim(),
    ])
  }
  return rows
}

/**
 * 把导入结果写成 `students.json` 的内容。
 *
 * 只有 `students` 一个字段——**不加来源备注**（2026-11-15 定：少即是多，
 * 查不到来源再说；加了就多一处要维护的字段）。
 */
export function toRosterFile(students: readonly RosterStudent[]): string {
  const body = {
    students: students.map((s) => ({ studentId: s.studentId, name: s.name, password: s.password })),
  }
  return `${JSON.stringify(body, null, 2)}\n`
}
