/**
 * usePluginEvent - UI 组件订阅插件事件总线
 *
 * 插件事件总线此前只有发出方没有消费方；宿主 UI 通过本 hook 以 `ui` 身份订阅
 * SystemEvent（如 PLUGIN_CONFIG_CHANGED），实现「插件配置/状态变化 → 界面实时响应」。
 * 事件总线会校验事件类型（未知事件不送达），并在卸载时自动退订。
 */
import { useEffect, useLayoutEffect, useRef } from 'react'
import { PluginManager } from '@/plugins/PluginManager'
import type { SystemEvent } from '@/plugins/interfaces'

export function usePluginEvent(event: SystemEvent, handler: (data: unknown) => void): void {
  const handlerRef = useRef(handler)
  // 与 useEscapeClose 同范式：回调经 ref 始终取最新值，监听只注册一次
  useLayoutEffect(() => {
    handlerRef.current = handler
  })

  useEffect(() => {
    const pm = PluginManager.getInstance()
    const listener = (data: unknown) => handlerRef.current(data)
    pm.subscribe('ui', event, listener)
    return () => pm.unsubscribe('ui', event, listener)
  }, [event])
}
