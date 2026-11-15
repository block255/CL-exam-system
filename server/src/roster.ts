/**
 * 名单：学号 / 姓名 / 密码。
 *
 * 密码**明文**存（ADR-021 定的临时方案）：教师考前要能查、能重置。
 * 以后对接学校统一认证，这份文件整个废掉。
 */
import { readTextFile } from './file.ts'
import { rosterPath, type ServerConfig } from './config.ts'

export interface RosterEntry {
  studentId: string
  name: string
  password: string
}

export async function loadRoster(config: ServerConfig, rosterFile: string): Promise<Map<string, RosterEntry>> {
  const path = rosterPath(config, rosterFile)
  let text: string
  try {
    text = await readTextFile(path)
  } catch {
    throw new Error(`找不到名单：${path}`)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    throw new Error(`名单不是合法 JSON：${(err as Error).message}`)
  }

  const list = (parsed as { students?: unknown }).students
  if (!Array.isArray(list) || list.length === 0) throw new Error('名单为空：students 必须是数组且非空')

  const out = new Map<string, RosterEntry>()
  for (const raw of list) {
    const item = raw as Partial<RosterEntry>
    const studentId = String(item.studentId ?? '').trim()
    const name = String(item.name ?? '').trim()
    const password = String(item.password ?? '')
    if (studentId === '') throw new Error('名单里有空的 studentId')
    if (name === '') throw new Error(`名单里 ${studentId} 没有姓名`)
    if (out.has(studentId)) throw new Error(`名单里学号重复：${studentId}`)
    out.set(studentId, { studentId, name, password })
  }
  return out
}
