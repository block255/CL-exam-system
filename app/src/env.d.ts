/**
 * Vite 在构建时替换的常量（见 `vite.config.ts` 的 `define`）。
 *
 * `__BUILD_AT__`：构建时刻（ISO 字符串）。交卷包里会带一条，用来判断
 * "这台机器上跑的客户端是什么时候打的包"——排查旧包问题用。
 */
declare const __BUILD_AT__: string
