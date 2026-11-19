/**
 * 版本（edition），与 `app/src/edition.ts` 同义。
 *
 * 两个包各自构建（前端走 vite、壳走 esbuild），所以各自有一行常量；**来源是同一个**
 * 构建时的 `HUST_EXAM_EDITION`，`scripts/pack_client.ps1 -Edition` 一次设好、两边都读。
 */
declare const __EDITION__: 'release' | 'debug'

export type Edition = 'release' | 'debug'

export const EDITION: Edition = __EDITION__

/** 是否 debug 版：数据根与壳目录名跟着它分叉，别让两个版本互相踩 `sessions\` */
export const IS_DEBUG = EDITION === 'debug'
