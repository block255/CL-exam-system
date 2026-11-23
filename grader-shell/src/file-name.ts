/** 文件名规则：批次包 / 答案 / 判题记录 / 成绩表共用同一套清洗口径。 */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const BATCH_STAMP = /-(\d{8}-\d{4})$/

/** 试卷标题 → 安全的文件名主干。非法字符换 `_`、去结尾点与空格、保留名前加 `_`、最多 120 字。 */
export function safeFileBase(title: string, fallback: string): string {
  let base = title
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim()
    .replace(/[. ]+$/, '')
  if (base === '') base = fallback
  if (RESERVED.test(base)) base = `_${base}`
  if (base.length > 120) base = base.slice(0, 120).trim() || fallback
  return base
}

/** `yyyyMMdd-HHmm`（本地时间）。 */
export function stamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`
}

/** 从 `batchId`（`<examId>-<yyyyMMdd-HHmm>`）取打包时刻；取不到就用当前时刻。 */
export function batchStamp(batchId: string, now = new Date()): string {
  return BATCH_STAMP.exec(batchId)?.[1] ?? stamp(now)
}

/** 判题记录文件名：`<试卷标题>-判题记录-<批次打包时刻>.json`。 */
export function recordFileName(title: string, fallback: string, batchId: string, now = new Date()): string {
  return `${safeFileBase(title, fallback)}-判题记录-${batchStamp(batchId, now)}.json`
}

export const RECORD_MARK = '-判题记录-'

export function isRecordFileName(name: string): boolean {
  return name.endsWith('.json') && name.includes(RECORD_MARK)
}
