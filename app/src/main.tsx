import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Monaco 的 worker 环境必须在任何编辑器创建之前配置好，所以这条 import 放最前
import './editor/monaco'
import App from './App'
import { registerLspProviders } from './lsp/providers'
import './styles/global.css'
import './styles/workbench.css'
import './styles/pages.css'

// 语言智能的 provider 全局注册一次（挂在 c / cpp / python 三个语言 id 上）
registerLspProviders()

const host = document.getElementById('root')
if (!host) {
  throw new Error('找不到 #root 挂载点：index.html 被改坏了')
}

createRoot(host).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
