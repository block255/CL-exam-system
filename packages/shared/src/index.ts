/**
 * @hust-exam/shared —— 前端与引擎之间**唯一的契约层**。
 *
 * 规矩：
 *  - 只放类型、常量、纯函数；不 import 任何运行时依赖（前端/引擎/桌面三边都要能加载）。
 *  - 方法名/字段名改动 = 破坏兼容，必须同时 bump PROTOCOL_VERSION。
 */

/** 协议版本：不兼容改动时 +1，引擎握手时比对，不一致前端直接报错而不是半死不活。 */
export const PROTOCOL_VERSION = 1

/**
 * 引擎宿主形态。
 * 同一份引擎代码，三种入口：
 *  - electron：作为 Electron 子进程被拉起（学生机桌面端）
 *  - agent   ：独立本机服务，给浏览器访问（学生机 / 教师机）
 *  - server  ：远端服务器托管（可选，后期）
 */
export type EngineMode = 'electron' | 'agent' | 'server'

/** 引擎握手 / 健康信息。前端连上后第一件事就是拿它。 */
export interface EngineInfo {
  name: string
  version: string
  protocol: typeof PROTOCOL_VERSION
  mode: EngineMode
  /** 实际监听端口（默认 5731；被占用时引擎会顺延并在此如实上报） */
  port: number
  /** 已探测到工具链的语言 id，如 ['c'] */
  languages: string[]
}

/** RPC 方法名。前端与引擎共用，避免两边各写一份字符串。 */
export const Rpc = {
  ping: 'engine.ping',
  health: 'engine.health',
} as const

export type RpcMethodName = (typeof Rpc)[keyof typeof Rpc]
