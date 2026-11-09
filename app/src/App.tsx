import Workbench from './workbench/Workbench'

/**
 * 入口：目前直接进工作台（模拟试卷）。
 * 登录页/待考页在接入「服务端 + 会话」那一批再加，先用 mockStudent 顶着。
 */
export default function App() {
  return <Workbench />
}
