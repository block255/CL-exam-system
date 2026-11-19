/**
 * 壳的构建：esbuild，顺手把 `__EDITION__` 注进去。
 *
 * 为什么不用 package.json 里那行 esbuild 命令：`--define` 的值要跟着环境变量
 * （`HUST_EXAM_EDITION`）走，写死在脚本里就成了第二个事实源，迟早跟前端构建分叉。
 */
import { build } from 'esbuild'

const edition = process.env.HUST_EXAM_EDITION === 'debug' ? 'debug' : 'release'

await build({
  entryPoints: ['src/main.ts', 'src/preload.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  define: { __EDITION__: JSON.stringify(edition) },
})

console.log(`[desktop] 构建完成（edition=${edition}）`)
