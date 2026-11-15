/**
 * 把交卷包打成一个 zip。
 *
 * 为什么是 zip（ADR-020）：
 *  - 一份提交 = 一个不可变文件，要么完整收到要么没收到，没有"收了一半"的中间态
 *  - 服务端落盘就是写文件，不解包
 *  - 批次包就是把这些 zip 再套一层，归档、拷走、留档都是文件操作
 *
 * 结构见 `契约/提交格式.md` §2：
 *   submission.json
 *   files/<subId>/<path>
 */
import { strToU8, zipSync } from 'fflate'
import type { SubmissionPackage } from '@hust-exam/shared'

/** 某题某小问的文件内容：`contents[subId][path] = 文本` */
export type SubmissionContents = Record<string, Record<string, string>>

export interface PackagedSubmission {
  zip: Uint8Array
  submissionId: string
}

export function packSubmission(pkg: SubmissionPackage, contents: SubmissionContents): PackagedSubmission {
  const entries: Record<string, Uint8Array> = {
    'submission.json': strToU8(JSON.stringify(pkg, null, 2)),
  }

  // 目录名用**小问 id**（q3-1），不是题目 id：一道题只有一个代码小问，但契约以小问为键
  for (const [subId, files] of Object.entries(contents)) {
    for (const [path, content] of Object.entries(files)) {
      entries[`files/${subId}/${path}`] = strToU8(content)
    }
  }

  return { zip: zipSync(entries, { level: 6 }), submissionId: pkg.submissionId }
}
