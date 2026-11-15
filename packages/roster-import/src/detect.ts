/**
 * 列识别与校验。
 *
 * 两段猜 + 一次人工兜底（`服务端/管理端.md` §13.3）：
 *   1. 看表头（前 10 行里命中 ≥2 个关键词的那一行就当表头）
 *   2. 没表头就按内容猜（学号列唯一且像号；姓名列基本是汉字）
 *   3. 猜错了老师在界面上改下拉 —— 所以这里的判断**只影响默认值，不影响正确性**
 *
 * 校验上有一条是硬的：**密码必须识别到，绝不静默用学号兜底**。
 * 系统替老师编一个密码，等于学生登不上，而且要等到考前五分钟才发现。
 */

export type RosterRole = 'ignore' | 'studentId' | 'name' | 'password'

export interface RosterStudent {
  studentId: string
  name: string
  password: string
}

export interface BuildResult {
  students: RosterStudent[]
  errors: string[]
  warnings: string[]
}

/** 表头关键词。短词（`id`）只认全等，长词才做包含——否则 "name" 里的 "me" 之类会误伤 */
const HEADER_HINTS: readonly (readonly [Exclude<RosterRole, 'ignore'>, readonly string[]])[] = [
  ['studentId', ['学号', '学籍号', '考生号', '考号', '学生编号', '学号/工号', 'studentid', 'studentno', 'id', 'no', 'sno']],
  ['name', ['姓名', '名字', '学生姓名', 'name']],
  ['password', ['密码', '口令', 'password', 'passwd', 'pwd']],
]

/** 学号：字母数字下划线连字符，4~20 位（够宽，别把 2023001 这种判掉） */
const ID_RE = /^[A-Za-z0-9_-]{4,20}$/
/** 姓名：2~8 个汉字或间隔号（`阿依古丽·买买提` 这种少数民族姓名也认） */
const NAME_RE = /^[\u3400-\u9fff·]{2,8}$/

/** 名单上限：超过这个数基本是选错文件了 */
const MAX_ROWS = 5000

function normalizeHeader(cell: string): string {
  return cell.replace(/[\s\u3000]/g, '').toLowerCase()
}

/** 一个表头单元格属于哪种列；认不出返回 null */
export function roleOfHeader(cell: string): RosterRole | null {
  const text = normalizeHeader(cell)
  if (text === '') return null
  for (const [role, hints] of HEADER_HINTS) {
    for (const hint of hints) {
      if (text === hint) return role
      if (hint.length >= 2 && text.includes(hint)) return role
    }
  }
  return null
}

/**
 * 找表头行：前 10 行里，第一个命中 ≥2 个关键词的行。
 *
 * 教务的表前面常有"2026 春 计科 1 班名单""序号 学号 姓名 班级"这类标题行，
 * 所以不能只看第一行。找不到返回 `-1`（当没表头处理）。
 */
export function findHeaderRow(rows: readonly string[][]): number {
  const limit = Math.min(rows.length, 10)
  for (let i = 0; i < limit; i += 1) {
    const row = rows[i] ?? []
    let hits = 0
    for (const cell of row) if (roleOfHeader(cell) !== null) hits += 1
    if (hits >= 2) return i
  }
  return -1
}

function countNonEmpty(rows: readonly string[][], col: number): number {
  let n = 0
  for (const row of rows) if ((row[col] ?? '').trim() !== '') n += 1
  return n
}

/** 这一列像不像学号：非空率高、几乎全唯一、形状像号 */
function looksLikeId(rows: readonly string[][], col: number): boolean {
  const values: string[] = []
  for (const row of rows) {
    const cell = (row[col] ?? '').trim()
    if (cell !== '') values.push(cell)
  }
  if (values.length < Math.max(2, rows.length * 0.8)) return false
  if (new Set(values).size !== values.length) return false
  return values.every((value) => ID_RE.test(value))
}

/** 这一列像不像姓名：≥80% 的单元格是 2~8 个汉字 */
function looksLikeName(rows: readonly string[][], col: number): boolean {
  const values: string[] = []
  for (const row of rows) {
    const cell = (row[col] ?? '').trim()
    if (cell !== '') values.push(cell)
  }
  if (values.length === 0) return false
  const han = values.filter((value) => NAME_RE.test(value)).length
  return han / values.length >= 0.8
}

/**
 * 猜每一列的角色。
 *
 * `header` 给了就按表头关键词认（认不出的列一律 `ignore`——宁可让老师选，
 * 也别瞎猜；猜错一格就是把密码列当成了班级列）。
 */
export function guessRoles(header: readonly string[] | null, rows: readonly string[][]): RosterRole[] {
  const width = Math.max(header?.length ?? 0, ...rows.map((row) => row.length), 1)
  const roles: RosterRole[] = new Array(width).fill('ignore')

  if (header !== null) {
    for (let col = 0; col < width; col += 1) {
      const role = roleOfHeader(header[col] ?? '')
      if (role !== null) roles[col] = role
    }
    return roles
  }

  // 没表头：先找学号，再找姓名（**密码不猜**——猜错了两百个人登不上）
  for (let col = 0; col < width; col += 1) {
    if (looksLikeId(rows, col)) {
      roles[col] = 'studentId'
      break
    }
  }
  for (let col = 0; col < width; col += 1) {
    if (roles[col] !== 'ignore') continue
    if (looksLikeName(rows, col)) {
      roles[col] = 'name'
      break
    }
  }
  return roles
}

export interface BuildInput {
  rows: readonly string[][]
  roles: readonly RosterRole[]
  /** `rows[0]` 在文件里是第几行（1 基），把错误说成人话用 */
  firstRowNumber: number
}

/** 按列映射把数据行拼成学生列表；不过就只返回错误，**不返回半成品** */
export function buildStudents(input: BuildInput): BuildResult {
  const { rows, roles, firstRowNumber } = input
  const errors: string[] = []
  const warnings: string[] = []

  const idCol = roles.indexOf('studentId')
  const nameCol = roles.indexOf('name')
  const pwdCol = roles.indexOf('password')

  if (idCol < 0) errors.push('没识别到学号列：请在下面的下拉里指定哪一列是学号')
  if (pwdCol < 0) {
    errors.push('没识别到密码列：回表格里补一列密码重新选文件，或点「用学号作为密码」')
  }
  if (rows.length === 0) errors.push('表里没有数据行')
  if (rows.length > MAX_ROWS) errors.push(`数据行太多（${rows.length} 行），请确认选对了文件`)
  if (errors.length > 0) return { students: [], errors, warnings }

  if (nameCol < 0) warnings.push('没识别到姓名列，显示时用学号代替')
  // 没有姓名列时上面的提示已经说清楚了，不再逐行重复一遍
  const reportEmptyNames = nameCol >= 0

  const students: RosterStudent[] = []
  const firstSeen = new Map<string, number>()
  const emptyNames: number[] = []

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i] ?? []
    const rowNumber = firstRowNumber + i
    const studentId = (row[idCol] ?? '').trim()
    const name = nameCol < 0 ? '' : (row[nameCol] ?? '').trim()
    const password = (row[pwdCol] ?? '').trim()

    if (studentId === '') {
      errors.push(`第 ${rowNumber} 行：学号是空的`)
      continue
    }
    if (!ID_RE.test(studentId)) {
      errors.push(`第 ${rowNumber} 行：学号「${studentId}」不像学号（只允许字母数字下划线连字符，4~20 位）`)
      continue
    }
    if (password === '') {
      errors.push(`第 ${rowNumber} 行：${studentId} 没有密码`)
      continue
    }

    const prev = firstSeen.get(studentId)
    if (prev !== undefined) {
      errors.push(`第 ${rowNumber} 行：学号 ${studentId} 与第 ${prev} 行重复`)
      continue
    }
    firstSeen.set(studentId, rowNumber)

    if (name === '' && reportEmptyNames) emptyNames.push(rowNumber)
    students.push({ studentId, name: name === '' ? studentId : name, password })
  }

  if (emptyNames.length > 0) {
    warnings.push(
      `${emptyNames.length} 行没有姓名，显示时用学号代替（第 ${emptyNames.slice(0, 5).join('、')}${emptyNames.length > 5 ? '…' : ''} 行）`,
    )
  }

  // **有错就没有结果**：宁可返回空名单让老师重来，也别让人以为"只导进去 1 个人"是正常的
  if (errors.length > 0) return { students: [], errors, warnings }
  return { students, errors, warnings }
}

/**
 * 「用学号作为密码」：**老师按的那个按钮**背后的动作。
 *
 * 和"静默兜底"的区别不在结果，在**谁决定、什么时候暴露**：这是老师当面按的，
 * 结果会填进表格让他看见，还要再点一次「确定」。
 */
export function fillPasswordWithId(rows: readonly string[][], roles: readonly RosterRole[]): {
  rows: string[][]
  roles: RosterRole[]
} {
  const idCol = roles.indexOf('studentId')
  if (idCol < 0) return { rows: rows.map((row) => [...row]), roles: [...roles] }

  const nextRoles = [...roles]
  let pwdCol = nextRoles.indexOf('password')
  const width = Math.max(...rows.map((row) => row.length), nextRoles.length)

  if (pwdCol < 0) {
    pwdCol = width
    nextRoles[pwdCol] = 'password'
  }

  const next = rows.map((row) => {
    const copy: string[] = []
    for (let c = 0; c < Math.max(row.length, pwdCol + 1); c += 1) copy[c] = row[c] ?? ''
    copy[pwdCol] = (row[idCol] ?? '').trim()
    return copy
  })
  return { rows: next, roles: nextRoles }
}
