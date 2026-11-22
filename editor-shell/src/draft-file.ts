/**
 * 草稿文件的纯操作：默认文件名、补扩展名、原子写。
 *
 * 这个文件**不 import electron**，所以能直接 `node --test`。
 */
import { rename, unlink, writeFile } from 'node:fs/promises'

const DRAFT_SUFFIX = '.examdraft.json'

/** Windows 保留名：`CON.examdraft.json` 一样打不开，得绕开 */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** 标题 → 安全的文件名主干（非法字符、保留名、结尾点空格、长度）。 */
function safeBase(title: string, fallback: string): string {
  let base = title
    .trim()
    // Windows 非法字符 + 控制字符
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim()
    // 结尾的点和空格会被资源管理器吃掉，干脆不留
    .replace(/[. ]+$/, '')

  if (base === '') base = fallback
  if (RESERVED.test(base)) base = `_${base}`
  // 给后缀留位置：Windows 单个文件名上限 255
  if (base.length > 120) base = base.slice(0, 120).trim() || fallback
  return base
}

/** 标题 → 默认文件名。老师能看懂、Windows 能存。 */
export function suggestDraftFileName(title: string): string {
  return `${safeBase(title, '未命名试卷')}${DRAFT_SUFFIX}`
}

/**
 * 补扩展名。老师手打 `foo.json` 时换成 `foo.examdraft.json`，
 * 而不是叠成 `foo.json.examdraft.json`。
 */
export function ensureDraftExtension(path: string): string {
  const lower = path.toLowerCase()
  if (lower.endsWith(DRAFT_SUFFIX)) return path
  if (lower.endsWith('.json')) return `${path.slice(0, -'.json'.length)}${DRAFT_SUFFIX}`
  return `${path}${DRAFT_SUFFIX}`
}

/**
 * 交付物文件名：`<试卷标题>-paper.json` / `<试卷标题>-answer.json`（`产物与校验.md` §1）。
 *
 * 标题清洗后为空就用 `examId` 兜底；标题非法字符换 `_`，保留名前面加 `_`。
 */
export function exportBaseName(title: string, examId: string): string {
  return safeBase(title, examId)
}

/** 交付物文件名：`<试卷标题>-paper.json` */
export function paperFileName(title: string, examId: string): string {
  return `${exportBaseName(title, examId)}-paper.json`
}

/** 交付物文件名：`<试卷标题>-answer.json` */
export function answerFileName(title: string, examId: string): string {
  return `${exportBaseName(title, examId)}-answer.json`
}

/**
 * 原子写：先写同目录的临时文件，再改名覆盖。
 *
 * 写一半断电/磁盘满时，原来的草稿还在（临时文件清掉）。
 */
export async function writeTextAtomic(path: string, text: string): Promise<void> {
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`
  try {
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, path)
  } catch (error) {
    try {
      await unlink(tmp)
    } catch {
      /* 临时文件可能根本没建出来 */
    }
    throw error
  }
}
