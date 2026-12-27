/**
 * uiStore.setContractAlerts / dismissContractAlert 行为
 *
 * 守门点：扫描结果等价时（曲库写入无关字段触发重扫）不得重置 contractAlertDismissed，
 * 否则用户已关闭的到期横幅会在每次保存歌曲后重现。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { useUIStore } from '@/stores/uiStore'
import type { Song } from '@/types'

const songA = { id: 'a' } as Song
const songB = { id: 'b' } as Song

describe('uiStore 签约到期提醒', () => {
  beforeEach(() => {
    useUIStore.setState({ contractAlerts: null, contractAlertDismissed: false })
  })

  it('等价快照重扫（新对象同内容）不重置关闭状态', () => {
    const { setContractAlerts, dismissContractAlert } = useUIStore.getState()
    setContractAlerts({ expiringCount: 1, expiredCount: 0, songs: [songA] })
    dismissContractAlert()
    expect(useUIStore.getState().contractAlertDismissed).toBe(true)

    setContractAlerts({ expiringCount: 1, expiredCount: 0, songs: [songA] })
    expect(useUIStore.getState().contractAlertDismissed).toBe(true)
  })

  it('提醒内容变化（新增命中歌曲 / 计数变化）时允许横幅重现', () => {
    const { setContractAlerts, dismissContractAlert } = useUIStore.getState()
    setContractAlerts({ expiringCount: 1, expiredCount: 0, songs: [songA] })
    dismissContractAlert()

    setContractAlerts({ expiringCount: 1, expiredCount: 1, songs: [songA, songB] })
    expect(useUIStore.getState().contractAlertDismissed).toBe(false)
    expect(useUIStore.getState().contractAlerts?.expiredCount).toBe(1)
  })

  it('横幅「查看」：切到音乐库并指向首个命中歌曲，消费后清空', () => {
    const { setContractAlerts, openContractAlertSong, clearContractAlertTarget } = useUIStore.getState()
    setContractAlerts({ expiringCount: 1, expiredCount: 0, songs: [songA, songB] })
    openContractAlertSong()
    expect(useUIStore.getState().activeTab).toBe('library')
    expect(useUIStore.getState().contractAlertTargetSongId).toBe('a')
    clearContractAlertTarget()
    expect(useUIStore.getState().contractAlertTargetSongId).toBeNull()
  })

  it('由有到无（null）清空横幅与关闭状态', () => {
    const { setContractAlerts, dismissContractAlert } = useUIStore.getState()
    setContractAlerts({ expiringCount: 2, expiredCount: 0, songs: [songA] })
    dismissContractAlert()

    setContractAlerts(null)
    expect(useUIStore.getState().contractAlerts).toBeNull()
    expect(useUIStore.getState().contractAlertDismissed).toBe(false)
  })
})
