/**
 * 帧编解码：`Content-Length: N\r\n\r\n<json>`
 *
 * LSP 与 DAP **用的是同一种帧**（两个协议都借自同一套 Netstring 式约定），
 * 所以这层只留一份：调试适配器与语言服务都走它。
 *
 * 拆成纯函数是为了能单测——粘包、拆包、中文长度这三件事都不靠真进程就能验。
 * 协议见 https://microsoft.github.io/language-server-protocol/specification#header-part
 */

const HEADER_END = '\r\n\r\n'

/**
 * 一帧的字节序列。
 *
 * `Content-Length` 是**字节数**不是字符数：消息里有中文时按 `body.length`（字符）算会少，
 * 接收端会读不满而永久等待。
 */
export function encodeFrame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  const header = Buffer.from(`Content-Length: ${body.length}${HEADER_END}`, 'ascii')
  return Buffer.concat([header, body])
}

export interface FrameReader {
  push(chunk: Buffer): void
  /** 还剩多少字节没解完（测试与诊断用） */
  pending(): number
}

/**
 * 增量解析器：管道给多少喂多少，凑够一帧就回调一次。
 *
 * 一次 chunk 里可能有两帧（粘包），一帧也可能跨好几个 chunk（拆包），
 * 所以不能按"一次一个消息"写。
 */
export function createFrameReader(onMessage: (message: unknown) => void): FrameReader {
  let buf = Buffer.alloc(0)

  return {
    push(chunk: Buffer): void {
      buf = Buffer.concat([buf, chunk])

      for (;;) {
        const at = buf.indexOf(HEADER_END)
        if (at < 0) return

        const header = buf.subarray(0, at).toString('ascii')
        // 头字段名大小写不敏感；两个协议都允许别的头（Content-Type 之类）夹在中间
        const match = /content-length:\s*(\d+)/i.exec(header)
        if (match === null) {
          throw new Error(`帧缺少 Content-Length：${header.slice(0, 120)}`)
        }

        const length = Number(match[1])
        const bodyStart = at + HEADER_END.length
        if (buf.length < bodyStart + length) return

        const body = buf.subarray(bodyStart, bodyStart + length).toString('utf8')
        buf = buf.subarray(bodyStart + length)
        onMessage(JSON.parse(body))
      }
    },

    pending(): number {
      return buf.length
    },
  }
}
