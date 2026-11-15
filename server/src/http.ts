/**
 * 最小的 HTTP 工具：信封、JSON body、CORS。
 *
 * 为什么手写不引框架：一共四个端点、没有中间件需求，少一个依赖就少一处升级风险。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ApiErrorCode, RevokedReason } from '@hust-exam/shared'

export interface ErrorBody {
  code: ApiErrorCode | 'not-implemented'
  message: string
  /** already-submitted 时带上已有回执 */
  receipt?: unknown
  /** `token-revoked` 时带上原因，客户端据此挑提示文案（契约 §10.1）*/
  reason?: RevokedReason
}

export function serverTime(): string {
  return new Date().toISOString()
}

/** 每个响应都带 serverTime —— 这是客户端校时机制的基础，不要漏 */
export function sendOk(res: ServerResponse, data: unknown): void {
  sendJson(res, 200, { ok: true, serverTime: serverTime(), data })
}

export function sendErr(res: ServerResponse, status: number, error: ErrorBody): void {
  sendJson(res, status, { ok: false, serverTime: serverTime(), error })
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  // CORS：开发时页面在 5730、服务端在 8080，属于跨源；Electron 里也是不同源。
  // 机房内网 + 断外网，这里放开来源是可接受的（见 服务端/部署.md）。
  res.setHeader('access-control-allow-origin', '*')
  res.setHeader('access-control-allow-headers', 'authorization, content-type, x-submission-id, x-student-id')
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

/** 预检请求：因为客户端会带 Authorization，浏览器一定先问一次 */
export function handlePreflight(res: ServerResponse): void {
  res.setHeader('access-control-allow-origin', '*')
  res.setHeader('access-control-allow-headers', 'authorization, content-type, x-submission-id, x-student-id')
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')
  res.setHeader('access-control-max-age', '600')
  res.writeHead(204)
  res.end()
}

/** 读 JSON body，带体积上限（不设上限等于给内存开了个洞）*/
export async function readJsonBody<T>(req: IncomingMessage, limitBytes: number): Promise<T> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = chunk as Buffer
    total += buf.length
    if (total > limitBytes) throw new Error('请求体过大')
    chunks.push(buf)
  }
  if (total === 0) return {} as T
  const text = Buffer.concat(chunks).toString('utf8')
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error('请求体不是合法 JSON')
  }
}
