/**
 * 壳的构建：esbuild 把 main / preload 打成 CJS（照 `desktop/build.mjs`）。
 *
 * 依赖的 `@hust-exam/editor-core` 是 TS 源码直供，会被一起打进来；
 * 它依赖的 `@hust-exam/shared` 走 `packages/shared/dist`（先 build 一次）。
 */
import { build } from 'esbuild'

await build({
  entryPoints: ['src/main.ts', 'src/preload.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  sourcemap: true,
  logLevel: 'info',
})
