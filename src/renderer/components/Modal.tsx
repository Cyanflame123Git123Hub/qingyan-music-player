/**
 * Modal - 模态/浮层原语（全局复用）
 *
 * 把「scrim 遮罩 + 居中面板 + Portal 到 body + 统一 zIndex 阶梯 + 点空白关闭 +
 * Escape 关闭」收敛到一处。此前各模态各自手写 position:fixed / inset:0 /
 * zIndex(1000/1500/2000 不一) 且散落定位基准问题（transform 祖先会改变
 * fixed 子元素基准），统一经 createPortal 挂 body 后从根上消除。
 *
 * 设计：
 * - 始终 Portal 到 document.body（无 body 时回落原位置渲染，SSR/测试兜底）
 * - zIndex 阶梯：默认 1500（介于普通内容与沉浸层 9999 之间），可传 zIndex 覆盖
 * - scrim 默认关闭时点遮罩即关（onClose 为空则不关）；`scrim={false}` 可去遮罩
 * - 内建 useEscapeClose（onClose 存在时）
 * - 面板样式可经 panelStyle / panelClassName 覆盖，保留各模态的响应式宽度差异
 */
import React, { type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useEscapeClose } from '@/hooks/useEscapeClose'

export interface ModalProps {
  /** 关闭动作（点击遮罩 / Escape 触发）；传 undefined = 不自动关闭（如纯展示） */
  onClose?: () => void
  /** 面板内容 */
  children: React.ReactNode
  /** 无障碍名（挂在面板容器 aria-label / role=dialog） */
  ariaLabel?: string
  /** zIndex 阶梯（默认 1500；沉浸层等需更高时传 9999） */
  zIndex?: number
  /** 是否渲染半透明 scrim（默认 true） */
  scrim?: boolean
  /** scrim 额外样式（如 blur） */
  scrimStyle?: CSSProperties
  /** 面板基础样式（宽度/最大高/圆角/背景等），与默认合并（默认值可被覆盖） */
  panelStyle?: CSSProperties
  /** 面板 className（如响应式断点类） */
  panelClassName?: string
  /** 点 scrim 是否关闭（默认 = onClose 是否存在） */
  closeOnScrimClick?: boolean
}

/** 面板默认样式：不透明模态表面（防底层文字穿透），居中，宽度自适应 */
const PANEL_BASE: CSSProperties = {
  background: 'var(--modal-surface)',
  backdropFilter: 'blur(var(--blur-lg))',
  WebkitBackdropFilter: 'blur(var(--blur-lg))',
  border: '1px solid var(--border-glass)',
  borderRadius: 16,
  boxShadow: 'var(--shadow-glass-lg)',
  overflow: 'hidden',
}

export function Modal({
  onClose,
  children,
  ariaLabel,
  zIndex = 1500,
  scrim = true,
  scrimStyle,
  panelStyle,
  panelClassName,
  closeOnScrimClick,
}: ModalProps) {
  // 内建 Escape 关闭（onClose 存在时生效；沉浸层可传 capture 场景自行用 useEscapeClose）
  useEscapeClose(onClose)

  const doClose = closeOnScrimClick ?? !!onClose

  const tree = (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      {scrim && (
        <div
          aria-hidden
          onClick={() => { if (doClose) onClose?.() }}
          style={{
            position: 'absolute',
            inset: 0,
            background: 'var(--modal-scrim)',
            ...scrimStyle,
          }}
        />
      )}
      <div
        role="dialog"
        aria-label={ariaLabel}
        className={panelClassName}
        style={{ position: 'relative', maxWidth: '100%', maxHeight: '90vh', ...PANEL_BASE, ...panelStyle }}
      >
        {children}
      </div>
    </div>
  )

  // Portal 到 body：脱离 .view-enter（will-change:transform）等祖先，避免 fixed 定位基准被改变
  return typeof document !== 'undefined' ? createPortal(tree, document.body) : tree
}

export default Modal
