/**
 * 本包会 import 自己的 CSS；`tsc` 不认识 .css，这里补个声明。
 * 真正的处理由 Vite 完成（打包进宿主的样式表）。
 */
declare module '*.css'
