/**
 * Vite 配置。
 *
 * `base: './'` 是死规矩：页面最后用 `file://` 加载（打包进壳里），
 * 绝对路径会被解析到盘符根 → 白屏。
 * 开发端口 5751（5730 客户端 / 5731 引擎 / 5740 控制台 / 5750 管理端）。
 */
import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@hust-exam/shared': fileURLToPath(new URL('../packages/shared/src/index.ts', import.meta.url)),
      '@hust-exam/editor-core': fileURLToPath(new URL('../packages/editor-core/src/index.ts', import.meta.url)),
    },
  },
  server: {
    port: 5751,
    strictPort: true,
    watch: {
      // 编辑工具会在同目录建 `.xxx.<pid>.<uuid>.tmpdir/`；watch 到这些临时路径
      // Windows 会报 EBUSY，Vite 的 watcher 直接把 dev server 弄退。忽略掉。
      ignored: ['**/.*.tmpdir', '**/.*.tmpdir/**', '**/.*.tmp'],
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
})
