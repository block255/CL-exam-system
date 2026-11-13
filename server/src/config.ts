/**
 * 服务端配置。
 *
 * 只有一份 `server.json`（路径可用 `HUST_EXAM_SERVER_CONFIG` 覆盖）。
 * 试卷路径**不配置**：约定是 `<数据根>/<examId>-paper.json`，
 * 这样试卷编辑器导出的文件名拷进来就能用，不用改名。
 */
import { existsSync, readFileSync } from 'node:fs'
import { stripBom } from './file.ts'
import { isAbsolute, join, resolve } from 'node:path'

export interface ServerConfig {
  port: number
  host: string
  /** 数据根：试卷、名单、token、提交、批次包都在它下面 */
  dataRoot: string
  /** 本场考试的场次标识（不是"卷"的标识，见 契约/试卷格式.md）*/
  examId: string
  /** 单个提交包上限（MB）*/
  maxUploadMb: number
  /** 时间到自动交卷的错峰窗口（秒）；0 = 关掉错峰，除非只有十几个人 */
  autosubmitJitterSec: number
  /** 开考之前多少分钟就允许拉卷（让学生提前登录）*/
  openBeforeMin: number
}

const DEFAULTS = {
  port: 8080,
  host: '0.0.0.0',
  maxUploadMb: 20,
  autosubmitJitterSec: 30,
  openBeforeMin: 10,
}

export function configPath(): string {
  return resolve(process.env.HUST_EXAM_SERVER_CONFIG ?? join(process.cwd(), 'server.json'))
}

export function loadConfig(): ServerConfig {
  const path = configPath()
  if (!existsSync(path)) {
    throw new Error(
      `找不到配置文件：${path}\n` +
        `写一份这样的 server.json：\n` +
        JSON.stringify(
          { port: 8080, host: '0.0.0.0', dataRoot: 'D:\\\\exam-data', examId: 'sample-always-open' },
          null,
          2,
        ),
    )
  }

  // 老师用记事本编辑会带 BOM，读的时候必须容忍（见 file.ts）
  const raw = JSON.parse(stripBom(readFileSync(path, 'utf8'))) as Partial<ServerConfig>
  const examId = String(raw.examId ?? '').trim()
  if (examId === '') throw new Error('server.json 缺少 examId')
  if (!/^[A-Za-z0-9_-]+$/.test(examId)) {
    throw new Error(`examId 只能含字母数字下划线连字符：${examId}`)
  }

  const dataRootRaw = String(raw.dataRoot ?? './data')
  return {
    port: Number(raw.port ?? DEFAULTS.port),
    host: String(raw.host ?? DEFAULTS.host),
    dataRoot: isAbsolute(dataRootRaw) ? dataRootRaw : resolve(process.cwd(), dataRootRaw),
    examId,
    maxUploadMb: Number(raw.maxUploadMb ?? DEFAULTS.maxUploadMb),
    autosubmitJitterSec: Number(raw.autosubmitJitterSec ?? DEFAULTS.autosubmitJitterSec),
    openBeforeMin: Number(raw.openBeforeMin ?? DEFAULTS.openBeforeMin),
  }
}

/** 试卷文件：`<dataRoot>/<examId>-paper.json` */
export function paperPath(config: ServerConfig): string {
  return join(config.dataRoot, `${config.examId}-paper.json`)
}

/** 名单文件 */
export function rosterPath(config: ServerConfig): string {
  return join(config.dataRoot, 'students.json')
}

/** 已签发的 token（落盘，重启后学生不用重新登录）*/
export function tokensPath(config: ServerConfig): string {
  return join(config.dataRoot, 'tokens.json')
}

/** 某个学生的提交目录（D-2 会往里写） */
export function submissionDirOf(config: ServerConfig, studentId: string): string {
  return join(config.dataRoot, 'submissions', safeSegment(studentId))
}

/** 目录名收敛：学号进文件系统前只留安全字符 */
export function safeSegment(value: string): string {
  const out = value.replace(/[^\w.-]/g, '_')
  return out === '' || out === '.' || out === '..' ? '_' : out
}
