/**
 * desktopBackgroundGeometry - 桌面背景窗口几何常量（主进程窗口与渲染层共用的单一真源）
 *
 * 桌面背景窗口为透明、无边框、非置顶的全屏窗口，铺满主显示器工作区。
 * 不拦截指针事件，让桌面图标与下层窗口保持可交互。
 */

/** 桌面背景窗口覆盖范围：主显示器工作区（不含任务栏） */
export const DESKTOP_BG_COVER_WORKAREA = true
/** 窗口是否置顶（false：位于桌面图标与常规窗口之下，作为壁纸层） */
export const DESKTOP_BG_ALWAYS_ON_TOP = false
/** 窗口是否显示在任务栏（false：后台常驻，不抢占任务栏） */
export const DESKTOP_BG_SKIP_TASKBAR = true
