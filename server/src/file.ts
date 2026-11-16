/**
 * 读文件的小工具。
 *
 * ## 为什么要剥 BOM
 *
 * 机房里老师很可能用记事本编辑 `server.json` / `students.json`，
 * Windows 记事本保存 UTF-8 时会**带 BOM**（`EF BB BF`），
 * 而 `JSON.parse` 见到 `\uFEFF` 直接抛 `Unexpected token`。
 *
 * 契约里写的是"UTF-8 无 BOM"，但**读的时候必须容忍有 BOM**：
 * 我们控制不了别人怎么存文件，而报错信息是给老师看的，不应该卡在这种地方。
 */
import { open, readFile, rename } from 'node:fs/promises'

/** 去掉开头的 BOM 字符 */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/** 读文本文件并剥掉 BOM */
export async function readTextFile(path: string): Promise<string> {
  return stripBom(await readFile(path, 'utf8'))
}

/** 同一进程内递增，避免并发写同一路径时抢同一个 `.tmp` */
let tmpSeq = 0

/**
 * 单文件原子写：先写 `.tmp`、fsync、再 rename。
 *
 * 断电之后要么是完整的旧内容，要么是完整的新内容，**不会是半个文件**。
 * `run.json` / `tokens.json` 这类"读坏了整场考试就乱"的文件必须走这里。
 *
 * **`.tmp` 名必须唯一**：固定叫 `${path}.tmp` 时，两个并发写者会抢同一个临时文件 ——
 * 先完成的那个 rename 走了，后一个就 `ENOENT`；更坏的情况是一个把另一个写了一半的
 * 文件 rename 成正式文件（内容被截断）。2026-11-16 用 8 个并发登录实测就是这么坏的。
 */
export async function writeFileAtomic(path: string, text: string): Promise<void> {
  const tmp = `${path}.${process.pid}-${++tmpSeq}.tmp`
  const handle = await open(tmp, 'w')
  try {
    await handle.writeFile(text, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(tmp, path)
}
