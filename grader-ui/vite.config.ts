import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/** 判题器页面：5752（客户端 5730 / 引擎 5731 / 控制台 5740 / 管理端 5750 / 编辑器 5751）。 */
export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@hust-exam/shared': fileURLToPath(new URL('../packages/shared/src/index.ts', import.meta.url)),
      '@hust-exam/grader-core': fileURLToPath(new URL('../packages/grader-core/src/index.ts', import.meta.url)),
    },
  },
  server: { port: 5752, strictPort: true },
  build: { outDir: 'dist', emptyOutDir: true },
})
