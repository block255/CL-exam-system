/**
 * 名单导入的守卫测试（`node --test`，零新依赖）。
 *
 * 这些用例守的是**最容易出错、又最不容易在界面上看出来**的东西：
 * 编码、表头行位置、列乱序、以及"密码缺了就报错而不是编一个"。
 */
import { strict as assert } from 'node:assert'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import ExcelJS from 'exceljs'
import { fillPasswordWithId, buildStudents, importRosterFile } from '../src/index.ts'
import { decodeCsv, parseCsv, sniffDelimiter } from '../src/csv.ts'

/**
 * 中文版 Excel「另存为 CSV」写出来的字节（GB18030）。
 *
 * 内容是 `学号,姓名,密码,班级` + 两行数据。**不能写成字符串**——
 * 测试要的正是"这串字节不是合法 UTF-8"，写成字符串就测不到那条回退。
 */
const GBK_CSV_BASE64 =
  '0ae6xSzQ1cP7LMPcwusssOC8tg0KMjAyMzAwMSzVxcj9LDIwMjMwMDEsvMa/xjGw4A0KMjAyMzAwMizA7svELDg4ODg4OCy8xr/GMbDgDQo='

let dir = ''

async function makeXlsx(name: string, rows: (string | number)[][]): Promise<string> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Sheet1')
  for (const row of rows) ws.addRow(row)
  const path = join(dir, name)
  await wb.xlsx.writeFile(path)
  return path
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'roster-import-'))
})

after(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('CSV 底层', () => {
  it('引号里的逗号与换行不当分隔符', () => {
    const rows = parseCsv('a,"b,c","d\ne"\n1,2,3\n', ',')
    assert.deepEqual(rows, [
      ['a', 'b,c', 'd\ne'],
      ['1', '2', '3'],
    ])
  })

  it('`""` 解成一个引号', () => {
    assert.deepEqual(parseCsv('"说""你好"""\n', ','), [['说"你好"']])
  })

  it('按第一行猜分隔符', () => {
    assert.equal(sniffDelimiter('a;b;c'), ';')
    assert.equal(sniffDelimiter('a\tb\tc'), '\t')
    assert.equal(sniffDelimiter('a,b,c'), ',')
  })
})

describe('编码回退', () => {
  it('GB18030 的字节不是合法 UTF-8，要能认出来并按中文解', async () => {
    const bytes = Buffer.from(GBK_CSV_BASE64, 'base64')
    assert.throws(() => new TextDecoder('utf-8', { fatal: true }).decode(bytes), '这段字节居然被当成 UTF-8 了')

    const decoded = decodeCsv(bytes)
    assert.equal(decoded.encoding, 'gb18030')
    assert.match(decoded.text, /学号,姓名,密码,班级/)
  })

  it('GB18030 的 CSV 能直接导入出学生', async () => {
    const path = join(dir, 'gbk.csv')
    await writeFile(path, Buffer.from(GBK_CSV_BASE64, 'base64'))
    const result = await importRosterFile(path)
    assert.equal(result.encoding, 'gb18030')
    assert.deepEqual(result.roles, ['studentId', 'name', 'password', 'ignore'])
    assert.deepEqual(
      result.students.map((s) => s.studentId),
      ['2023001', '2023002'],
    )
    assert.equal(result.students[0]?.name, '张三')
  })
})

describe('列识别', () => {
  it('跳过标题行，按表头认列，多余的列忽略', async () => {
    const path = await makeXlsx('title.xlsx', [
      ['2026 春 计科 1 班 名单'],
      ['序号', '姓名', '学号', '班级'],
      [1, '张三', '2023001', '计科1班'],
    ])
    const result = await importRosterFile(path)
    assert.equal(result.headerRow, 1)
    assert.deepEqual(result.roles, ['ignore', 'name', 'studentId', 'ignore'])
    // 缺密码列 → 报错，且**不给半成品**
    assert.equal(result.students.length, 0)
    assert.match(result.errors.join(), /没识别到密码列/)
  })

  it('没有姓名列不拦，用学号代替并提示一句', async () => {
    const path = await makeXlsx('noname.xlsx', [
      ['学号', '密码'],
      ['2023001', '111111'],
    ])
    const result = await importRosterFile(path)
    assert.deepEqual(result.students, [{ studentId: '2023001', name: '2023001', password: '111111' }])
    assert.equal(result.errors.length, 0)
    assert.match(result.warnings.join(), /没识别到姓名列/)
  })

  it('「用学号作为密码」补一列，补完就能过', async () => {
    const rows = [
      ['张三', '2023001'],
      ['李四', '2023002'],
    ]
    const filled = fillPasswordWithId(rows, ['name', 'studentId'])
    const built = buildStudents({ rows: filled.rows, roles: filled.roles, firstRowNumber: 1 })
    assert.equal(built.errors.length, 0)
    assert.deepEqual(
      built.students.map((s) => s.password),
      ['2023001', '2023002'],
    )
  })
})

describe('校验', () => {
  it('重复学号 / 空学号 / 空密码 / 学号格式，一次全报出来', async () => {
    const path = await makeXlsx('bad.xlsx', [
      ['学号', '姓名', '密码'],
      ['2023001', '张三', '111111'],
      ['2023001', '张三二号', '222222'],
      ['', '空号', '333333'],
      ['2023004', '没密码', ''],
      ['abc', '学号不像号', '444444'],
    ])
    const result = await importRosterFile(path)
    assert.equal(result.students.length, 0, '有错就不该返回学生')
    const text = result.errors.join('\n')
    assert.match(text, /第 3 行：学号 2023001 与第 2 行重复/)
    assert.match(text, /第 4 行：学号是空的/)
    assert.match(text, /第 5 行：2023004 没有密码/)
    assert.match(text, /第 6 行：学号「abc」不像学号/)
  })

  it('老格式 .xls 明确拒绝', async () => {
    const path = join(dir, 'old.xls')
    await writeFile(path, 'not really an xls')
    await assert.rejects(() => importRosterFile(path), /老格式 \.xls 请另存为 xlsx/)
  })
})
