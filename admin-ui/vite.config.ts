/**
 * Vite 配置。
 *
 * **`base: './'` 是死规矩**：页面最后用 `file://` 加载（打包进壳里），
 * 绝对路径 `/assets/...` 会被解析到盘符根 → 白屏（客户端壳踩过这条）。
 */
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    port: 5750,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
})
