/**
 * queueStore 镜像窗口只读持久化守护
 *
 * 迷你窗同步 playMode / 乐观切换模式时会 setState({ mode })；
 * 镜像窗口（mini.html）的 persist 写入必须被丢弃，不能把迷你窗水合的陈旧队列快照
 * 覆盖回共享 localStorage。
 */
import { describe, it, expect, afterEach, vi } from 'vitest'

describe('queueStore 镜像窗口只读持久化', () => {
  const originalLocation = Object.getOwnPropertyDescriptor(window, 'location')

  afterEach(() => {
    if (originalLocation) Object.defineProperty(window, 'location', originalLocation)
    else delete (window as unknown as { location?: unknown }).location
    localStorage.clear()
    vi.resetModules()
  })

  it('迷你窗口写 mode 不会覆盖共享 localStorage 中主窗口保存的队列快照', async () => {
    const seeded = {
      state: {
        mode: 'loop',
        items: [{
          song: {
            id: 'main-song',
            path: '/music/main.mp3',
            title: 'Main',
            artist: 'A',
            album: '',
            duration: 1,
            addedAt: 0,
            updatedAt: 0,
          },
        }],
        currentIndex: 0,
        interrupt: [],
      },
      version: 0,
    }
    localStorage.setItem('qingyan-queue', JSON.stringify(seeded))
    Object.defineProperty(window, 'location', {
      value: { pathname: '/mini.html' },
      configurable: true,
      writable: true,
    })
    vi.resetModules()

    const { useQueueStore } = await import('@/stores/queueStore')
    // 镜像窗口允许读取水合
    expect(useQueueStore.getState().mode).toBe('loop')

    // 等价于 MiniPlayerApp 乐观切模式 / useMiniAudioSync 同步 playMode
    useQueueStore.setState({ mode: 'shuffle' })

    // 写入被丢弃：共享 localStorage 仍是主窗口先前保存的快照
    const persisted = JSON.parse(localStorage.getItem('qingyan-queue') ?? '{}') as {
      state?: { mode?: string; items?: unknown[] }
    }
    expect(persisted.state?.mode).toBe('loop')
    expect(persisted.state?.items).toHaveLength(1)
  })
})
