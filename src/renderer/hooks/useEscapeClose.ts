/**
 * useEscapeClose - 模态/浮层的 Escape 关闭监听（全局复用）
 *
 * 此前 6+ 个模态（沉浸层 / 详情面板 / 歌词卡 / 日记 / 日历 / 封面查看器）
 * 各自逐字复制同一段 window keydown → Escape → onClose 的监听与清理。
 * 收敛到本 hook：监听只注册一次（依赖 capture），回调经 ref 始终取最新值，
 * 调用方可安全传入每次渲染变化的闭包（如状态依赖的 requestClose）。
 *
 * @param onClose Escape 时执行的关闭动作（传 null 表示仅挂载不监听，可选）
 * @param options.capture 是否捕获阶段（沉浸层用 true 以先于其它 handler 拦截）
 */
import { useEffect, useLayoutEffect, useRef } from 'react'

export interface UseEscapeCloseOptions {
  /** true 时用捕获阶段（沉浸层需要在 App 全局 keydown 之前拦截） */
  capture?: boolean
}

export function useEscapeClose(
  onClose: (() => void) | null | undefined,
  options: UseEscapeCloseOptions = {},
): void {
  const { capture = false } = options
  const cbRef = useRef(onClose)
  // 回调同步放到 layout effect：既保证事件触发前 ref 已是最新值，
  // 又避免「渲染期写 ref」触发 react-hooks/refs（并发渲染下渲染不提交会留下脏值）
  useLayoutEffect(() => {
    cbRef.current = onClose
  })

  // 监听只注册一次（依赖 capture）；回调经 ref 始终取最新值，
  // 调用方可安全传入每次渲染变化的闭包（如状态依赖的 requestClose）而不反复重挂监听。
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cbRef.current?.()
    }
    window.addEventListener('keydown', handler, capture)
    return () => window.removeEventListener('keydown', handler, capture)
  }, [capture])
}
