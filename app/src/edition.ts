/**
 * 版本（edition）：`release` = 发给学生的正常版；`debug` = 带调试面板的内部版。
 *
 * **编译期常量**：`__EDITION__` 由 `vite.config.ts` 的 `define` 注入（值来自构建时的
 * `HUST_EXAM_EDITION`，打包脚本传）。于是 `IS_DEBUG` 在分发版里恒为 `false`，
 * 它守着的分支会被整块删掉——不是运行时藏起来的入口（ADR-040）。
 *
 * 判断一律用这里的常量：别再读环境变量、也别让壳再传一份，两个来源迟早会分叉。
 */
import type { Edition } from '@hust-exam/shared'

export const EDITION: Edition = __EDITION__

/** 是否 debug 版（分发版里折叠成 `false`，相关代码被剔掉） */
export const IS_DEBUG = EDITION === 'debug'
