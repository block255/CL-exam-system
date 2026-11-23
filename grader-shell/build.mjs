#!/usr/bin/env node
/**
 * 壳的构建：
 *  - `main` / `preload` → CJS（Electron 主进程 / 预加载）
 *  - `worker.ts` → ESM `.mjs`（`runner-core` 用 `import.meta.url`，CJS 下会炸）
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
  entryPoints: ['src/worker.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: 'dist/grade-worker.mjs',
  sourcemap: true,
  logLevel: 'info',
})

await build({
  entryPoints: ['src/rerun-worker.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: 'dist/rerun-worker.mjs',
  sourcemap: true,
  logLevel: 'info',
})
