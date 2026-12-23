/**
 * 主视图统一页面容器样式
 *
 * 设置 / 个性主题 / 关于三个页面共用同一最大宽度与水平内边距，
 * 切换页面时内容边缘保持对齐。滚动由 Shell 的 .view-enter 容器统一承担，
 * 页面自身不再嵌套滚动条。
 */

import type { CSSProperties } from 'react'

/** 三个设置类页面统一内容最大宽度（原 760 / 960 / 1040 收敛为 960） */
export const PAGE_MAX_WIDTH = 960

/** 统一页面容器：居中、最大宽度、上下留白；具体页面按需追加 gap */
export const pageContainerStyle: CSSProperties = {
  minHeight: '100%',
  width: '100%',
  maxWidth: PAGE_MAX_WIDTH,
  margin: '0 auto',
  padding: '4px 8px 24px',
  display: 'flex',
  flexDirection: 'column',
}
