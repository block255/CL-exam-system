/**
 * 开始批改前的环境预检。
 *
 * 规格：`判题流程.md` §2 / `界面规格.md` §7。原则是**配置问题在开始前拦住**，
 * 不要等判到某个学生才发现"这台机器没有 Python"，再把问题记到学生头上。
 */
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AnswerFile, AnswerKey } from '@hust-exam/shared'
import type { SandboxState } from '@hust-exam/runner-core'
import { configureRunnerCore, getPack, loadBuiltinPacks, probePack } from '@hust-exam/runner-core'
import type { PreflightIssue, PreflightResult } from './ipc.ts'

export interface PreflightPaths {
  toolsRoot: string
  languagesDir: string
  runtimeDir: string
  installRoot: string
}

export interface PreflightOptions {
  answer: AnswerFile
  paths: PreflightPaths
  dataRoot: string
  batchId: string
  /** strict 沙箱状态；`host: null` 时禁用批改（ADR-076，不降级） */
  sandbox?: SandboxState
}

/** 答案里实际要判的编程语言（去重、排序）。 */
export function requiredLanguages(answer: AnswerFile): string[] {
  const out = new Set<string>()
  for (const key of Object.values(answer.subs) as AnswerKey[]) {
    if (key.kind === 'code') out.add(key.language)
  }
  return [...out].sort()
}

export async function runPreflight(options: PreflightOptions): Promise<PreflightResult> {
  const { answer, paths, dataRoot, batchId, sandbox } = options
  const issues: PreflightIssue[] = []
  const languages = requiredLanguages(answer)

  // 判题器不降级：沙箱没起来就不许开始批改（ADR-076）。
  if (sandbox !== undefined && sandbox.host === null) {
    issues.push({ code: 'sandbox', message: `沙箱未就绪：${sandbox.reason}` })
  }
  // 沙箱起来了也可能"容器写不了自己的 TEMP"——那是 gcc/程序起不来的直接原因，
  // 必须在开批前实测（`--print-sid` 在 profile 被重建时也会绿，见 沙箱.md §6）。
  if (sandbox !== undefined && sandbox.host !== null && sandbox.temp !== undefined && !sandbox.temp.ok) {
    issues.push({
      code: 'sandbox-temp',
      message: `容器写不了自己的 TEMP：${sandbox.temp.reason ?? '未知原因'}`,
    })
  }

  configureRunnerCore({
    toolsRoot: paths.toolsRoot,
    dataRoot: join(dataRoot, batchId),
    installRoot: paths.installRoot,
    languagesDir: paths.languagesDir,
    runtimeDir: paths.runtimeDir,
  })
  loadBuiltinPacks()

  for (const language of languages) {
    const pack = getPack(language)
    if (pack === undefined) {
      issues.push({ code: 'language-missing', message: `缺少 ${language} 的语言包（${paths.languagesDir}）` })
      continue
    }
    await probePack(pack)
    if (pack.available !== true) {
      issues.push({
        code: 'toolchain',
        message: `${language} 的工具链用不了：${pack.unavailableReason ?? '探测失败'}`,
      })
    }
  }

  // 判题目录得能建能写；否则判到一半会整批停。
  const dir = join(dataRoot, batchId)
  const probe = join(dir, `.preflight-${process.pid}.tmp`)
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(probe, '', 'utf8')
  } catch (error) {
    issues.push({
      code: 'data-dir',
      message: `判题目录不可写：${dir}（${error instanceof Error ? error.message : String(error)}）`,
    })
  }
  // 这是探针文件；删不掉不算"目录不可写"（Windows 杀毒/索引偶尔会短暂占用）。
  await unlink(probe).catch(() => undefined)

  return { ok: issues.length === 0, issues, languages }
}
