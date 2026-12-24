/**
 * usePlatform - 渲染层读取主进程权威平台标识（process.platform）
 *
 * 平台相关的能力判断（如 WASAPI 独占仅 Windows）不应各页自行嗅探 UA：
 * 统一从 `app:get-info` 取主进程口径，未返回前为空串（按「能力未知」处理）。
 */

import { useEffect, useState } from 'react'

export function usePlatform(): string {
  const [platform, setPlatform] = useState('')
  useEffect(() => {
    let cancelled = false
    void window.electronAPI?.getAppInfo?.()
      ?.then((info) => {
        if (!cancelled) setPlatform(info.platform)
      })
      .catch(() => {
        // 主进程未就绪时保持未知，能力判断回落默认值
      })
    return () => {
      cancelled = true
    }
  }, [])
  return platform
}
