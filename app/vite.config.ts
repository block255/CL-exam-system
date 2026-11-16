import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/**
 * 前端构建配置。
 *
 * 端口约定（整个项目统一，写进 notes/design/工程配置.md）：
 *  - 5730：Vite 开发服务器（只开发时用）
 *  - 5731：引擎服务（开发/生产都是它；浏览器访问 http://127.0.0.1:5731）
 */
export default defineConfig({
  // 显式写 root：不依赖启动时的 cwd（从仓库根、从 app\、从桌面壳里起都能命中 app\index.html）
  root: fileURLToPath(new URL('.', import.meta.url)),
  // 构建时刻打进产物：交卷包里带一条，排查"这台机器上的客户端是不是旧包"用
  // （2026-11-16 就是靠 `paper.endAt` 有没有出现才发现绿色目录里的包是 11-15 的）
  define: {
    __BUILD_AT__: JSON.stringify(new Date().toISOString()),
  },
  // 相对 base：桌面壳用 loadFile() 走 file:// 打开构建产物，
  // 绝对路径 /assets/... 在 file:// 下会解析成盘符根 → 白屏（实测 2026-11-15）
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      // 共享包直接指向源码：monorepo 里省掉一次构建，类型也对得上
      '@hust-exam/shared': fileURLToPath(new URL('../packages/shared/src/index.ts', import.meta.url)),
    },
  },
  server: {
    port: 5730,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
})
