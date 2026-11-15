/**
 * 去掉应用菜单。
 *
 * **为什么要它**：Electron 的默认菜单里有 `View → Reload / Toggle Developer Tools`。
 * 我们的每个壳都是"给老师或学生用的一个窗口"，那个菜单既没用、又容易误点——
 * 点一下 `重新加载` 就把面板重载了（考场上这是噪音）。
 *
 * **为什么放进 desktop-kit**：这不是哪个壳自己的偏好，是**所有壳的统一规矩**。
 * 早先客户端与管理端各自写了一遍 `Menu.setApplicationMenu(null)`，控制台却自己
 * 拼了一个「文件 / 视图」菜单——于是三个窗口长得不一样。放进这里之后，
 * 新壳（判题器、试卷编辑器）只要调一次，就不会再出现这种不一致。
 */
import { Menu } from 'electron'

/** 去掉整个应用菜单（窗口标题栏与关闭按钮不受影响）*/
export function removeAppMenu(): void {
  Menu.setApplicationMenu(null)
}
