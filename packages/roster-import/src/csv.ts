/**
 * CSV 读成二维表。
 *
 * 两个坑，都在这里解决：
 *
 * 1. **编码**：中文版 Excel「另存为 CSV」默认写的是 **GB18030**，不是 UTF-8。
 *    所以先按 UTF-8 严格解，解不动（抛错）再按 GB18030 解。
 *    Node 24 自带完整 ICU，`TextDecoder('gb18030')` 直接可用。
 * 2. **分隔符**：中文 Excel 在部分区域设置下用分号，从别处导出来的可能是制表符。
 *    按第一行里各候选字符出现次数最多的那个定。
 */

export type CsvEncoding = 'utf-8' | 'gb18030'

export interface DecodedCsv {
  text: string
  encoding: CsvEncoding
}

/** 去掉 UTF-8 BOM 后严格按 UTF-8 解；解不动就按 GB18030 再解一次 */
export function decodeCsv(bytes: Uint8Array): DecodedCsv {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8' }
  }
  try {
    // fatal: 出现非法字节序列就抛，而不是塞一堆 U+FFFD 让后面的列识别全部错位
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' }
  } catch {
    return { text: new TextDecoder('gb18030').decode(bytes), encoding: 'gb18030' }
  }
}

export type Delimiter = ',' | ';' | '\t'

/** 按第一行里出现次数最多的候选字符定分隔符（默认逗号） */
export function sniffDelimiter(text: string): Delimiter {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim() !== '') ?? ''
  let best: Delimiter = ','
  let bestCount = 0
  for (const ch of [',', ';', '\t'] as const) {
    let count = 0
    for (const c of firstLine) if (c === ch) count += 1
    if (count > bestCount) {
      best = ch
      bestCount = count
    }
  }
  return best
}

/**
 * RFC 4180 解析：双引号包裹、`""` 转义、字段里可以有分隔符与换行。
 *
 * 自己写而不是引库：这段逻辑一共四十行，而 CSV 解析的坑（引号、CRLF、尾随空字段）
 * 全都在这四十行里看得见——引个库反而要赌它的边界行为。
 */
export function parseCsv(text: string, delimiter: Delimiter): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let i = 0

  while (i < text.length) {
    const ch = text.charAt(i)

    if (inQuotes) {
      if (ch === '"') {
        if (text.charAt(i + 1) === '"') {
          field += '"'
          i += 2
          continue
        }
        inQuotes = false
        i += 1
        continue
      }
      field += ch
      i += 1
      continue
    }

    if (ch === '"') {
      inQuotes = true
      i += 1
      continue
    }
    if (ch === delimiter) {
      row.push(field)
      field = ''
      i += 1
      continue
    }
    if (ch === '\r') {
      i += 1
      continue
    }
    if (ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      i += 1
      continue
    }
    field += ch
    i += 1
  }

  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}
