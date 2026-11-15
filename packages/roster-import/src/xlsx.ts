/**
 * XLSX 读成二维表（exceljs）。
 *
 * 用库不用手写：xlsx 是 zip + 一堆 XML，读的那侧要处理共享字符串、内联字符串、
 * 富文本、日期序列号、合并单元格——这些边界不值得手赌，而写的那侧我们才自己来。
 */
import ExcelJS from 'exceljs'

export interface SheetTable {
  name: string
  /** 已全部转成字符串；行内多余的空单元格保持空串 */
  rows: string[][]
}

/** 单元格值 → 字符串。日期按本地日期时间显示，其它按可见文本。 */
function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('').trim()
    }
    if ('text' in value && typeof value.text === 'string') return value.text.trim()
    if ('result' in value) return cellText(value.result as ExcelJS.CellValue)
    if ('error' in value) return ''
  }
  return String(value).trim()
}

/** 读所有工作表，按文件里的顺序 */
export async function readXlsx(path: string): Promise<SheetTable[]> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(path)

  const sheets: SheetTable[] = []
  for (const sheet of workbook.worksheets) {
    const rows: string[][] = []
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = []
      const count = row.cellCount
      for (let c = 1; c <= count; c += 1) cells.push(cellText(row.getCell(c).value))
      // 整行空白就当它不存在（教务的表常有一堆空行）
      if (cells.some((cell) => cell !== '')) rows.push(cells)
    })
    sheets.push({ name: sheet.name, rows })
  }
  return sheets
}
