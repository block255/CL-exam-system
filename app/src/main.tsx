import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Monaco 的 worker 环境必须在任何编辑器创建之前配置好，所以这条 import 放最前
import './editor/monaco'
import App from './App'
import './styles/global.css'
import './styles/workbench.css'
import './styles/pages.css'

const host = document.getElementById('root')
if (!host) {
  throw new Error('找不到 #root 挂载点：index.html 被改坏了')
}

createRoot(host).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
