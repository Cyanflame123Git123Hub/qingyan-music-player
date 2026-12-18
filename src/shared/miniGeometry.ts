/**
 * miniGeometry - 迷你播放器几何常量（主进程窗口与渲染层卡片共用的单一真源）
 *
 * 高度构成（消除底部冗余空白的口径）：
 * - 收起态卡片 38px = 标题栏一行（拖拽区 38px）；原 56px 中内容区 18px
 *   在收起态完全空置（进度条 null、控件行 maxHeight 0），是底部空白的根因
 * - 展开态卡片 90px = 标题栏 38 + 进度条行 ~22 + 控件行 ≤28（border-box 含内边距）
 *   + 2px 字体度量余量；原 110px 有 ~20px 底部冗余
 * - 窗口 = 卡片 + 上下各 20px 透明边距（容纳阴影外扩：收起 11px / 展开 12px）
 */

/** 卡片四周透明边距（阴影外扩余量） */
export const MINI_MARGIN = 20
/** 卡片宽度 */
export const MINI_CARD_WIDTH = 320
/** 收起态卡片高度（仅标题栏） */
export const MINI_CARD_H_COLLAPSED = 38
/** 展开态卡片高度（标题栏 + 进度条行 + 控件行） */
export const MINI_CARD_H_EXPANDED = 90

/** 窗口宽度 = 卡片宽 + 左右透明边距 */
export const MINI_WIN_WIDTH = MINI_CARD_WIDTH + MINI_MARGIN * 2
/** 窗口收起高度 = 卡片 + 上下透明边距 */
export const MINI_WIN_HEIGHT_COLLAPSED = MINI_CARD_H_COLLAPSED + MINI_MARGIN * 2
/** 窗口展开高度 = 卡片 + 上下透明边距 */
export const MINI_WIN_HEIGHT_EXPANDED = MINI_CARD_H_EXPANDED + MINI_MARGIN * 2
