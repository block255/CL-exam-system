/**
 * @hust-exam/exam-ui —— 题面渲染组件，客户端与试卷编辑器共用。
 *
 * 只被 Vite 打进的渲染进程使用，所以**源码直接给**（`main` 指向 src/index.ts），
 * 不像 shared / runner-core 那样需要先编译出 dist。
 */
export { ContentBlockView, renderInline } from './ContentBlock.tsx'
