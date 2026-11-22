/**
 * 壳的构建：esbuild 分两段。
 *
 * 1. `main` / `preload` → CJS（照 `desktop/build.mjs`）；依赖的 `@hust-exam/editor-core`
 *    是 TS 源码直供，会被一起打进来。
 * 2. `reference-worker` → **ESM**（`.mjs`）。不能打 CJS：`runner-core` 的
 *    `RUNNER_CORE_ROOT` 用 `import.meta.url`，CJS 下 `import.meta` 为空会直接抛错。
 *    工具链与语言包目录由主进程显式传进来，不依赖 worker 自己按包根解析。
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

await build({
  entryPoints: ['src/reference-worker.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: 'dist/reference-worker.mjs',
  sourcemap: true,
  logLevel: 'info',
})
