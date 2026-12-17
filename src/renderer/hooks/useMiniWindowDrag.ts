/**
 * useMiniWindowDrag - 迷你播放器窗口拖拽逻辑
 *
 * 从 MiniPlayerApp 抽出：维护拖拽状态（起点、光标位置、涟漪），
 * 节流上报窗口位置并持久化；对外暴露拖拽区的 mousedown / mouseup 处理器。
 */

import { useState, useEffect, useRef, useCallback } from 'react'

// 拖拽中位置持久化的轮询间隔（ms）。
// 原 16ms（~62 次/秒 × get/save 两次 invoke ≈ 124 IPC/秒）对位置持久化而言过度：
// 位置持久化只为重启恢复，拖拽结束时 handleDragEnd 已有一次最终 save 兜底，
// 轮询只是「拖拽中被强杀」的安全网。降到 200ms（~5 次/秒，~10 IPC/秒）减少 98% 负载。
const DRAG_THROTTLE = 200

export interface MiniWindowDrag {
  isDragging: boolean
  dragOrigin: { x: number; y: number } | null
  dragMousePos: { x: number; y: number } | null
  ripples: Array<{ id: number; x: number; y: number }>
  onDragAreaMouseDown: (e: React.MouseEvent) => void
  onDragAreaMouseUp: (e: React.MouseEvent) => void
}

export function useMiniWindowDrag(): MiniWindowDrag {
  const [isDragging,      setIsDragging]      = useState(false)
  const [dragOrigin,      setDragOrigin]      = useState<{ x: number; y: number } | null>(null)
  const [dragMousePos,    setDragMousePos]    = useState<{ x: number; y: number } | null>(null)
  const [ripples,         setRipples]         = useState<Array<{ id: number; x: number; y: number }>>([])
  const dragTimerRef     = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastMoveRef      = useRef(0)
  const rippleIdRef      = useRef(0)
  // 用于追踪真实拖拽状态（mouseUp 事件可能在状态更新前触发，ref 避免闭包过时）
  const isDraggingRef    = useRef(false)

  // ── 拖拽开始：记录原点 + 涟漪 + 进入拖拽态 ──
  const handleDragStart = useCallback((clientX: number, clientY: number) => {
    // 涟漪
    const id = ++rippleIdRef.current
    setRipples((prev) => [...prev.slice(-3), { id, x: clientX, y: clientY }])
    setTimeout(() => setRipples((prev) => prev.filter((r) => r.id !== id)), 600)

    // 记录起点和鼠标位置
    setDragOrigin({ x: clientX, y: clientY })
    setDragMousePos({ x: clientX, y: clientY })
    setIsDragging(true)
    isDraggingRef.current = true

    // 节流上报位置
    dragTimerRef.current = setTimeout(() => {
      const tick = () => {
        const now = performance.now()
        if (now - lastMoveRef.current >= DRAG_THROTTLE) {
          lastMoveRef.current = now
          window.electronAPI.getMiniWindowPosition().then((p) => {
            window.electronAPI.saveMiniWindowPosition(p).catch(() => {})
          }).catch(() => {})
        }
        dragTimerRef.current = setTimeout(tick, DRAG_THROTTLE)
      }
      tick()
    }, 100)
  }, [])

  const handleDragEnd = useCallback(() => {
    setIsDragging(false)
    isDraggingRef.current = false
    setDragOrigin(null)
    setDragMousePos(null)
    if (dragTimerRef.current) {
      clearTimeout(dragTimerRef.current)
      dragTimerRef.current = null
    }
    window.electronAPI.getMiniWindowPosition().then((p) => {
      window.electronAPI.saveMiniWindowPosition(p).catch(() => {})
    }).catch(() => {})
  }, [])

  useEffect(() => {
    const onMouseUp = () => handleDragEnd()
    window.addEventListener('mouseup', onMouseUp)
    // 双保险：拖拽中指针移出窗口松开时，窗口收不到 mouseup（浏览器 mouseup
    // 不跟随捕获跨窗口传递），拖拽态会卡死、200ms 位置轮询泄漏。
    // 窗口失焦（blur）必然发生在指针离开窗口的时刻，据此收尾兜底。
    window.addEventListener('blur', onMouseUp)
    return () => {
      window.removeEventListener('mouseup', onMouseUp)
      window.removeEventListener('blur', onMouseUp)
    }
  }, [handleDragEnd])

  // ── 拖拽时跟踪鼠标位置 ──
  useEffect(() => {
    if (!isDragging) return
    const onMove = (e: MouseEvent) => setDragMousePos({ x: e.clientX, y: e.clientY })
    window.addEventListener('mousemove', onMove)
    return () => window.removeEventListener('mousemove', onMove)
  }, [isDragging])

  // ── 拖拽区 mouseDown ──
  const onDragAreaMouseDown = useCallback((e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('[data-no-drag]')) return
    setDragOrigin({ x: e.clientX, y: e.clientY })
    ;(e.currentTarget as HTMLDivElement).style.cursor = 'grabbing'
    handleDragStart(e.clientX, e.clientY)
  }, [handleDragStart])

  const onDragAreaMouseUp = useCallback((e: React.MouseEvent) => {
    // 松开即恢复常态光标：无论本次是否真正发生过拖拽，mouseup 后都应为 'grab'。
    // 原实现按 isDraggingRef 分两支、真拖拽后误设为 'grabbing'（且与窗口级 mouseup
    // 的 handleDragEnd 时序交织），表现为松手后标题栏光标长时间停留在「抓握」态。
    ;(e.currentTarget as HTMLDivElement).style.cursor = 'grab'
  }, [])

  return {
    isDragging,
    dragOrigin,
    dragMousePos,
    ripples,
    onDragAreaMouseDown,
    onDragAreaMouseUp,
  }
}
