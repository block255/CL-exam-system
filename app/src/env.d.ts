/**
 * Vite 在构建时替换的常量（见 `vite.config.ts` 的 `define`）。
 *
 * `__BUILD_AT__`：构建时刻（ISO 字符串）。交卷包里会带一条，用来判断
 * "这台机器上跑的客户端是什么时候打的包"——排查旧包问题用。
 */
declare const __BUILD_AT__: string

/**
 * `__EDITION__`：版本（`'release'` / `'debug'`），同样由 `vite.config.ts` 的 `define` 注入。
 * 值来自构建时的 `HUST_EXAM_EDITION`（打包脚本 `-Edition` 传），见 `src/edition.ts`。
 */
declare const __EDITION__: 'release' | 'debug'
