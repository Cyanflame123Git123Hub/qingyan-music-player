/**
 * useContractAlerts - 签约到期提醒扫描（App 挂载时跑一次 + 曲库/提醒天数变化重扫）
 *
 * 设计（§9.18.3 方案 A 启动扫描）：
 * - 纯内存 O(n)，n < 5000 时 <50ms，无 IPC 开销
 * - App 挂载后曲库加载完成时跑一次；之后 `libraryStore.songs` / `settingsStore.contractRemindDays`
 *   变化时 debounce 300ms 重扫（避免编辑歌词等高频写曲库时重复扫描）
 * - 结果写入 `uiStore.contractAlerts`，顶部 StatusBanner 消费；用户关闭横幅后本会话不重显
 * - 长期有效（endDate 为空）与生效中（active）条目不纳入提醒
 */

import { useEffect, useRef } from 'react'
import { useLibraryStore } from '@/stores/libraryStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'
import { scanContractAlerts } from '@/utils/contractAlert'

export function useContractAlerts(): void {
  const songs = useLibraryStore((s) => s.songs)
  const isLoading = useLibraryStore((s) => s.isLoading)
  const remindDays = useSettingsStore((s) => s.contractRemindDays ?? 7)
  const setContractAlerts = useUIStore((s) => s.setContractAlerts)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    // 曲库尚未完成首次加载时跳过（启动扫描等 loadLibrary 完成再跑）
    if (isLoading) return
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      // 直接遍历 Map 值：扫描与顺序无关，不必走 selectSortedSongs 做全库排序
      const songsMap = useLibraryStore.getState().songs
      if (songsMap.size === 0) {
        setContractAlerts(null)
        return
      }
      const result = scanContractAlerts(songsMap.values(), remindDays, Date.now())
      if (result.expiringCount === 0 && result.expiredCount === 0) {
        setContractAlerts(null)
      } else {
        setContractAlerts(result)
      }
    }, 300)
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [songs, remindDays, isLoading, setContractAlerts])
}
