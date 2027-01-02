/**
 * useMusicFolderDrop 音乐文件夹拖曳添加 hook 单测
 *
 * 覆盖：
 * - 外部拖入文件夹 → 主进程预检 → onDirectoryPending（进入确认条）
 * - 拖入音频文件 → 分流 onAudioFiles（不经文件夹预检）
 * - 应用内拖拽（dataTransfer 无 Files）→ 完全忽略
 * - 预检失败 / 重复文件夹 / 多目录取第一个 / 非桌面环境提示 / 拖悬闪灭
 *
 * jsdom 无法合成带真实路径的原生拖放：DragEvent 用最小结构替身，
 * electronAPI.getPathForFile 由 mock 提供（真实环境经 preload webUtils 提取）。
 * 渲染模式与 eqPanel.test.ts 同口径：createRoot + React.act（无 @testing-library）。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useMusicFolderDrop, type MusicFolderDropResult } from '@/hooks/useMusicFolderDrop'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

type HookOpts = Parameters<typeof useMusicFolderDrop>[0]

/** 挂载 hook 的探针组件：把 hook 结果透传给宿主 */
function HookProbe({ opts, expose }: { opts: HookOpts; expose: (r: MusicFolderDropResult) => void }) {
  expose(useMusicFolderDrop(opts))
  return null
}

/** 最小 DragEvent 替身（仅 hook 用到的字段） */
function makeDragEvent(opts: { hasFiles?: boolean; inside?: boolean } = {}) {
  return {
    dataTransfer: {
      types: opts.hasFiles === false ? ['text/plain'] : ['Files'],
      dropEffect: '',
      files: [] as unknown[],
    },
    currentTarget: { contains: () => opts.inside === true },
    relatedTarget: opts.inside ? ({} as Node) : null,
    preventDefault: vi.fn(),
  } as unknown as React.DragEvent
}

describe('useMusicFolderDrop 音乐文件夹拖曳添加', () => {
  let container: HTMLDivElement
  let root: Root
  let result: MusicFolderDropResult
  let mocks: {
    onDirectoryPending: ReturnType<typeof vi.fn<(dir: string) => void>>
    onAudioFiles: ReturnType<typeof vi.fn<(paths: string[]) => void>>
    isExistingFolder: ReturnType<typeof vi.fn<(dir: string) => boolean>>
    prepareDroppedDirectory: ReturnType<typeof vi.fn<(p: string) => Promise<{ ok: boolean; reason?: string }>>>
    prepareDroppedAudioFiles: ReturnType<typeof vi.fn<(ps: string[]) => Promise<{ ok: string[]; rejected: Array<{ path: string; reason: string }> }>>>
  }

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    if (typeof (window as unknown as { HTMLIFrameElement?: unknown }).HTMLIFrameElement === 'undefined') {
      Object.defineProperty(window, 'HTMLIFrameElement', {
        value: class HTMLIFrameElement {},
        configurable: true,
      })
    }
    mocks = {
      onDirectoryPending: vi.fn<(dir: string) => void>(),
      onAudioFiles: vi.fn<(paths: string[]) => void>(),
      isExistingFolder: vi.fn<(dir: string) => boolean>(() => false),
      prepareDroppedDirectory: vi.fn<(p: string) => Promise<{ ok: boolean; reason?: string }>>(async () => ({ ok: true })),
      prepareDroppedAudioFiles: vi.fn<(ps: string[]) => Promise<{ ok: string[]; rejected: Array<{ path: string; reason: string }> }>>(
        async (ps) => ({ ok: ps, rejected: [] }),
      ),
    }
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = {
      getPathForFile: (f: { __path?: string }) => f.__path ?? '',
      prepareDroppedDirectory: mocks.prepareDroppedDirectory,
      prepareDroppedAudioFiles: mocks.prepareDroppedAudioFiles,
    }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(React.createElement(HookProbe, {
        opts: { onDirectoryPending: mocks.onDirectoryPending, onAudioFiles: mocks.onAudioFiles, isExistingFolder: mocks.isExistingFolder },
        expose: (r: MusicFolderDropResult) => { result = r },
      }))
    })
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
  })

  /** 给当前挂载的探针喂一个 drop 事件（files 为磁盘路径） */
  async function dropPaths(paths: string[]) {
    const drop = makeDragEvent() as unknown as { dataTransfer: { files: unknown[] } }
    drop.dataTransfer.files = paths.map((p) => ({ __path: p, name: p }))
    await act(async () => { result.onDrop(drop as unknown as React.DragEvent) })
  }

  it('外部拖入合法文件夹：预检通过后进入确认条，拖悬高亮随后复位', async () => {
    const over = makeDragEvent()
    act(() => result.onDragOver(over))
    expect(result.isDragOver).toBe(true)
    expect(over.preventDefault).toHaveBeenCalled()

    await dropPaths(['E:/Music'])
    expect(result.isDragOver).toBe(false)
    expect(mocks.prepareDroppedDirectory).toHaveBeenCalledWith('E:/Music')
    expect(mocks.onDirectoryPending).toHaveBeenCalledWith('E:/Music')
    expect(result.dropMsg).toBeNull()
  })

  it('拖入音频文件先经主进程校验/会话授权，再分流到 onAudioFiles，不走文件夹预检', async () => {
    await dropPaths(['E:/Downloads/a.mp3', 'E:/Downloads/b.flac'])
    expect(mocks.prepareDroppedAudioFiles).toHaveBeenCalledWith(['E:/Downloads/a.mp3', 'E:/Downloads/b.flac'])
    expect(mocks.onAudioFiles).toHaveBeenCalledWith(['E:/Downloads/a.mp3', 'E:/Downloads/b.flac'])
    expect(mocks.prepareDroppedDirectory).not.toHaveBeenCalled()
    expect(mocks.onDirectoryPending).not.toHaveBeenCalled()
  })

  it('音频文件中被主进程拒绝的项不进 onAudioFiles，并给出去因提示', async () => {
    mocks.prepareDroppedAudioFiles.mockResolvedValue({
      ok: ['E:/Downloads/a.mp3'],
      rejected: [{ path: 'E:/Downloads/fake.mp3', reason: '文件不存在或不可读' }],
    })
    await dropPaths(['E:/Downloads/a.mp3', 'E:/Downloads/fake.mp3'])
    expect(mocks.onAudioFiles).toHaveBeenCalledWith(['E:/Downloads/a.mp3'])
    expect(result.dropMsg).toContain('文件不存在或不可读')
  })

  it('全部音频文件被拒绝时不调用 onAudioFiles', async () => {
    mocks.prepareDroppedAudioFiles.mockResolvedValue({
      ok: [],
      rejected: [{ path: 'E:/Downloads/x.mp3', reason: '不是文件' }],
    })
    await dropPaths(['E:/Downloads/x.mp3'])
    expect(mocks.onAudioFiles).not.toHaveBeenCalled()
    expect(result.dropMsg).toContain('不是文件')
  })

  it('混合拖入：文件夹走预检、音频走会话授权与导入，互不干扰', async () => {
    await dropPaths(['E:/NewFolder', 'E:/Downloads/a.mp3'])
    expect(mocks.onDirectoryPending).toHaveBeenCalledWith('E:/NewFolder')
    expect(mocks.prepareDroppedAudioFiles).toHaveBeenCalledWith(['E:/Downloads/a.mp3'])
    expect(mocks.onAudioFiles).toHaveBeenCalledWith(['E:/Downloads/a.mp3'])
  })

  it('旧 preload（无 prepareDroppedAudioFiles）时降级直接导入', async () => {
    ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
      getPathForFile: (f: { __path?: string }) => f.__path ?? '',
      prepareDroppedDirectory: mocks.prepareDroppedDirectory,
    }
    await dropPaths(['E:/Downloads/a.mp3'])
    expect(mocks.onAudioFiles).toHaveBeenCalledWith(['E:/Downloads/a.mp3'])
  })

  it('应用内拖拽（dataTransfer 无 Files）被忽略：不 preventDefault、不高亮', () => {
    const over = makeDragEvent({ hasFiles: false })
    act(() => result.onDragOver(over))
    expect(result.isDragOver).toBe(false)
    expect(over.preventDefault).not.toHaveBeenCalled()
    const drop = makeDragEvent({ hasFiles: false })
    act(() => result.onDrop(drop))
    expect(drop.preventDefault).not.toHaveBeenCalled()
    expect(mocks.onDirectoryPending).not.toHaveBeenCalled()
  })

  it('预检失败展示主进程原因，不进入确认条', async () => {
    mocks.prepareDroppedDirectory.mockResolvedValue({ ok: false, reason: '所选路径不是文件夹' })
    await dropPaths(['E:/SomeFile'])
    expect(mocks.onDirectoryPending).not.toHaveBeenCalled()
    expect(result.dropMsg).toBe('所选路径不是文件夹')
  })

  it('已在列表中的文件夹给出去重提示，不再次预检（不签令牌）也不进确认条', async () => {
    mocks.isExistingFolder.mockReturnValue(true)
    await dropPaths(['E:/Music'])
    expect(mocks.onDirectoryPending).not.toHaveBeenCalled()
    expect(mocks.prepareDroppedDirectory).not.toHaveBeenCalled()
    expect(result.dropMsg).toContain('已在列表中')
  })

  it('一次拖入多个文件夹：只对第 1 个预检/签令牌（避免单槽令牌被覆盖），多余的在提示中说明', async () => {
    await dropPaths(['E:/A', 'E:/B', 'E:/C'])
    expect(mocks.onDirectoryPending).toHaveBeenCalledTimes(1)
    expect(mocks.onDirectoryPending).toHaveBeenCalledWith('E:/A')
    // 关键：主进程令牌按 sender 单槽，多次预检会覆盖令牌导致确认 E:/A 失败
    expect(mocks.prepareDroppedDirectory).toHaveBeenCalledTimes(1)
    expect(mocks.prepareDroppedDirectory).toHaveBeenCalledWith('E:/A')
    expect(result.dropMsg).toContain('一次确认一个文件夹')
  })

  it('多文件夹中第 1 个预检失败：继续预检第 2 个并取其为待确认目录，同时提示失败原因', async () => {
    mocks.prepareDroppedDirectory.mockImplementation(async (p) =>
      p === 'E:/A' ? { ok: false, reason: '所选路径不是文件夹' } : { ok: true },
    )
    await dropPaths(['E:/A', 'E:/B'])
    expect(mocks.prepareDroppedDirectory.mock.calls.map((c) => c[0])).toEqual(['E:/A', 'E:/B'])
    expect(mocks.onDirectoryPending).toHaveBeenCalledWith('E:/B')
    expect(result.dropMsg).toContain('所选路径不是文件夹')
  })

  it('非桌面环境（无 electronAPI）给就地提示', async () => {
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = undefined
    await dropPaths(['E:/Music'])
    expect(result.dropMsg).toBe('该功能仅在桌面应用中可用')
    expect(mocks.onDirectoryPending).not.toHaveBeenCalled()
  })

  it('拖悬在子元素间移动不高亮闪灭，离开容器才复位', () => {
    act(() => result.onDragOver(makeDragEvent()))
    expect(result.isDragOver).toBe(true)
    // relatedTarget 在容器内：不复位
    act(() => result.onDragLeave(makeDragEvent({ inside: true })))
    expect(result.isDragOver).toBe(true)
    // relatedTarget 为 null（离开窗口）：复位
    act(() => result.onDragLeave(makeDragEvent()))
    expect(result.isDragOver).toBe(false)
  })
})
