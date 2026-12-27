/**
 * uiStore 自动更新状态行为
 *
 * 守门点：等价状态重复写入不重写；出现新目标版本号时允许关闭过的更新横幅重新展示。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { useUIStore } from '@/stores/uiStore'
import type { AutoUpdateState } from '@/types'

const disabled: AutoUpdateState = {
  status: 'disabled',
  currentVersion: '2.5.29',
  disabledReason: '自动更新未开启（需设置 MUSIC_PLAYER_ENABLE_AUTO_UPDATE=1）',
}

describe('uiStore 自动更新状态', () => {
  beforeEach(() => {
    useUIStore.setState({ autoUpdate: disabled, autoUpdateDismissed: false })
  })

  it('默认未启用 autoUpdate 写入后 banner 不渲染且不重置关闭态', () => {
    const { setAutoUpdate, dismissAutoUpdate } = useUIStore.getState()
    setAutoUpdate(disabled)
    expect(useUIStore.getState().autoUpdate.status).toBe('disabled')

    dismissAutoUpdate()
    setAutoUpdate({ ...disabled })
    expect(useUIStore.getState().autoUpdateDismissed).toBe(true)
  })

  it('等价状态（同内容新对象）不重写，关闭状态保持', () => {
    const { setAutoUpdate, dismissAutoUpdate } = useUIStore.getState()
    const available: AutoUpdateState = { status: 'available', currentVersion: '2.5.29', version: '2.6.0' }
    setAutoUpdate(available)
    dismissAutoUpdate()
    setAutoUpdate({ ...available })
    expect(useUIStore.getState().autoUpdateDismissed).toBe(true)
  })

  it('更先进度更新不重置关闭态；新版本号出现时重置', () => {
    const { setAutoUpdate, dismissAutoUpdate } = useUIStore.getState()
    setAutoUpdate({ status: 'available', currentVersion: '2.5.29', version: '2.6.0' })
    dismissAutoUpdate()
    setAutoUpdate({ status: 'downloading', currentVersion: '2.5.29', version: '2.6.0', percent: 30 })
    expect(useUIStore.getState().autoUpdateDismissed).toBe(true)

    setAutoUpdate({ status: 'available', currentVersion: '2.5.29', version: '2.6.1' })
    expect(useUIStore.getState().autoUpdateDismissed).toBe(false)
    expect(useUIStore.getState().autoUpdate.version).toBe('2.6.1')
  })

  it('关闭过 available 横幅后下载完成（同版本号）：重新允许 downloaded 横幅展示', () => {
    const { setAutoUpdate, dismissAutoUpdate } = useUIStore.getState()
    setAutoUpdate({ status: 'available', currentVersion: '2.5.29', version: '2.6.0' })
    dismissAutoUpdate()
    setAutoUpdate({ status: 'downloading', currentVersion: '2.5.29', version: '2.6.0', percent: 80 })
    expect(useUIStore.getState().autoUpdateDismissed).toBe(true)

    setAutoUpdate({ status: 'downloaded', currentVersion: '2.5.29', version: '2.6.0', percent: 100 })
    expect(useUIStore.getState().autoUpdate.status).toBe('downloaded')
    expect(useUIStore.getState().autoUpdateDismissed).toBe(false)
  })
})
