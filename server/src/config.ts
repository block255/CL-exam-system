/**
 * 服务端配置。
 *
 * 只有一份 `server.json`（路径可用 `HUST_EXAM_SERVER_CONFIG` 覆盖）。
 * **`examId` 与时间轴不在这里**——它们跟着场次走，进 `run.json`（ADR-030 / 033）。
 * 这里只剩"这台机器怎么跑"这六项，没有一项是老师现场该在界面上改的
 * （见 `服务端/管理端界面.md` §4.6）。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { stripBom } from './file.ts'
import { isAbsolute, join, resolve } from 'node:path'

export interface ServerConfig {
  port: number
  host: string
  /** 数据根：一场考试一个目录（run.json / 试卷 / 名单 / token / 提交 / 批次包都在它下面）*/
  dataRoot: string
  /** 单个提交包上限（MB）*/
  maxUploadMb: number
  /** 时间到自动交卷的**上传**错峰窗口（秒）：锁 UI 是即时的，只把上传散开。0 = 关掉，除非只有十几个人 */
  autosubmitJitterSec: number
  /** 开考之前多少分钟就允许拉卷（让学生提前登录）*/
  openBeforeMin: number
  /**
   * 同时处理多少份提交。其余在队列里等，队列也满了回 `429`。
   *
   * 一份提交大约 3 次 `fsync`（约 10 ms），所以 32 路足够把磁盘喂饱；
   * 再往上只是让更多请求一起排队。磁盘慢的机器可以调小。
   */
  maxConcurrentUploads: number
  /** 管理接口的独立端口：**只绑 127.0.0.1**，学生用的 port 上没有 /admin/* */
  adminPort: number
  /**
   * 管理接口的口令。
   *
   * **跟数据根走**（`<dataRoot>/admin-token.txt`）：起服务的入口不止一个
   * （管理端壳、开发控制台、手动 `node server/src/index.ts`），口令只活在谁的
   * 内存里，另一个入口起的服务就调不动 `/admin/*`。见 `管理端.md` §8.2。
   *
   * 空串 = 这个目录写不了（只读盘）且没人给环境变量，此时 `/admin/*` 一律 403。
   */
  adminToken: string
}

const DEFAULTS = {
  port: 8080,
  host: '0.0.0.0',
  maxUploadMb: 20,
  autosubmitJitterSec: 8,
  openBeforeMin: 10,
  maxConcurrentUploads: 32,
  adminPort: 8081,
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
          { port: 8080, host: '0.0.0.0', dataRoot: './data' },
          null,
          2,
        ) +
        `\n（examId 不在这里——它属于场次，由管理端写进 run.json）`,
    )
  }

  // 老师用记事本编辑会带 BOM，读的时候必须容忍（见 file.ts）
  const raw = JSON.parse(stripBom(readFileSync(path, 'utf8'))) as Partial<ServerConfig>
  const dataRootRaw = String(raw.dataRoot ?? './data')
  const dataRoot = isAbsolute(dataRootRaw) ? dataRootRaw : resolve(process.cwd(), dataRootRaw)

  return {
    port: Number(raw.port ?? DEFAULTS.port),
    host: String(raw.host ?? DEFAULTS.host),
    dataRoot,
    maxUploadMb: Number(raw.maxUploadMb ?? DEFAULTS.maxUploadMb),
    autosubmitJitterSec: Number(raw.autosubmitJitterSec ?? DEFAULTS.autosubmitJitterSec),
    openBeforeMin: Number(raw.openBeforeMin ?? DEFAULTS.openBeforeMin),
    maxConcurrentUploads: Number(raw.maxConcurrentUploads ?? DEFAULTS.maxConcurrentUploads),
    adminPort: Number(process.env.HUST_EXAM_ADMIN_PORT ?? raw.adminPort ?? DEFAULTS.adminPort),
    adminToken: resolveAdminToken(dataRoot),
  }
}

/**
 * 定管理口令，三处按顺序：
 *
 * 1. 环境变量 `HUST_EXAM_ADMIN_TOKEN`（管理端壳 spawn 时传，测试也走这条）
 * 2. `<dataRoot>/admin-token.txt`（开发控制台、手动起服务时读它）
 * 3. 都没有 → 生成一份**写盘**，这样下一个起服务的入口能接上
 *
 * 写盘失败（只读盘）不算启动失败：本次照样能用，只是重启后换一个口令。
 */
function resolveAdminToken(dataRoot: string): string {
  const fromEnv = String(process.env.HUST_EXAM_ADMIN_TOKEN ?? '').trim()
  if (fromEnv !== '') return fromEnv

  const path = join(dataRoot, 'admin-token.txt')
  try {
    const text = stripBom(readFileSync(path, 'utf8')).trim()
    if (text !== '') return text
  } catch {
    // 没有文件：下面生成
  }

  const token = randomBytes(16).toString('hex')
  try {
    writeFileSync(path, `${token}\n`, 'utf8')
    console.log(`[server] 管理口令已生成：${path}`)
  } catch {
    console.log(`[server] 管理口令写不进 ${path}：本次随机生成，重启会换一个`)
  }
  return token
}

/** 场次定义与状态：`<dataRoot>/run.json` */
export function runPath(config: ServerConfig): string {
  return join(config.dataRoot, 'run.json')
}

/** 审计时间线：`<dataRoot>/audit.jsonl` */
export function auditPath(config: ServerConfig): string {
  return join(config.dataRoot, 'audit.jsonl')
}

/** 试卷文件：`<dataRoot>/<run.paperFile>`（默认 `<examId>-paper.json`）*/
export function paperPath(config: ServerConfig, paperFile: string): string {
  return join(config.dataRoot, safeRelative(paperFile))
}

/** 名单文件：`<dataRoot>/<run.rosterFile>`（默认 `students.json`）*/
export function rosterPath(config: ServerConfig, rosterFile: string): string {
  return join(config.dataRoot, safeRelative(rosterFile))
}

/** 已签发的 token（落盘，重启后学生不用重新登录）*/
export function tokensPath(config: ServerConfig): string {
  return join(config.dataRoot, 'tokens.json')
}

/** 某个学生的提交目录 */
export function submissionDirOf(config: ServerConfig, studentId: string): string {
  return join(config.dataRoot, 'submissions', safeSegment(studentId))
}

/** 提交与批次包的根（参数只要 `dataRoot`，便于批次包模块单独复用）*/
export function submissionsRoot(config: { dataRoot: string }): string {
  return join(config.dataRoot, 'submissions')
}

export function batchesRoot(config: { dataRoot: string }): string {
  return join(config.dataRoot, 'batches')
}

/** 目录名收敛：学号进文件系统前只留安全字符 */
export function safeSegment(value: string): string {
  const out = value.replace(/[^\w.-]/g, '_')
  return out === '' || out === '.' || out === '..' ? '_' : out
}

/**
 * `run.json` 里的文件名只允许**单段**（不许 `..\` 之类往上跳）。
 *
 * `run.json` 由管理端生成、服务端只读，但它毕竟是磁盘上的文件：
 * 万一被谁改坏了，不能让服务端顺着它去读盘符根上的东西。
 */
export function safeRelative(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '') throw new Error('run.json 里的文件名是空的')
  if (/[\\/]/.test(trimmed) || trimmed === '..' || trimmed === '.') {
    throw new Error(`run.json 里的文件名只能是单段：${name}`)
  }
  return trimmed
}
