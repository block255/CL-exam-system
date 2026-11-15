/**
 * "立刻存档"的跨层钩子。
 *
 * 存档的真相在 `workbench/Workbench.tsx`（它手里有编辑器与作答状态），而**要走人的决定**
 * 在会话层（被老师踢下线、学号在别处登录）。会话层看不到工作台的 state，
 * 所以在这里挂一个钩子：工作台挂载时注册自己的 `flushSave`，会话层赶人之前先调一次。
 *
 * 没有工作台时（首页 / 登录页 / 成功页）钩子是空的，调用方无脑调即可。
 */
type FlushFn = () => Promise<unknown>

let hook: FlushFn | null = null

/** 工作台挂载时注册；返回取消函数（放在 `useEffect` 的返回值里） */
export function registerFlush(fn: FlushFn): () => void {
  hook = fn
  return () => {
    if (hook === fn) hook = null
  }
}

/**
 * 尽力存一次，**失败不抛**。
 *
 * 存档失败本来就只影响"崩溃后能不能恢复"（见 本地存储.md §3），而调用这个的场合
 * 往往是人已经要被赶走了——存不下去也得让他回到登录页。
 */
export async function flushBeforeLeaving(): Promise<void> {
  try {
    await hook?.()
  } catch {
    // 照走
  }
}
