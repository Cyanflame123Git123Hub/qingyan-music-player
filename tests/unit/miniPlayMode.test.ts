/**
 * 迷你窗循环模式切换链路守护（静态解析，不依赖 DOM 运行时）
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import * as Lucide from 'lucide-react'
import { PLAY_MODES } from '@/types'
import { PLAY_MODE_META } from '@/components/layout/player-bar/modeMeta'

function readSource(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf-8')
}

describe('迷你窗播放模式切换', () => {
  const ipc = readSource('src/main/ipc.ts')
  const listeners = readSource('src/renderer/hooks/useAppEventListeners.ts')
  const mirror = readSource('src/renderer/utils/audioMirror.ts')
  const sync = readSource('src/renderer/hooks/useMiniAudioSync.ts')
  const mini = readSource('src/renderer/MiniPlayerApp.tsx')

  it('白名单 / 主窗口处理 / 镜像快照 / 迷你窗同步闭合', () => {
    expect(ipc).toContain("'cycle-play-mode'")
    expect(listeners).toContain("action === 'cycle-play-mode'")
    expect(listeners).toContain('setQueueMode(')
    expect(listeners).toContain('pushAudioMirrorSnapshot()')
    expect(mirror).toContain('playMode: queue.mode')
    expect(sync).toContain('data.playMode')
    expect(sync).toContain('isPlayMode(data.playMode)')
    expect(mini).toContain("sendControl('cycle-play-mode')")
    expect(mini).toContain('aria-label="切换播放模式"')
  })

  it('四模式图标均为 lucide-react 有效导出且文案单一真源', () => {
    expect(PLAY_MODES).toEqual(['sequential', 'single', 'loop', 'shuffle'])
    for (const mode of PLAY_MODES) {
      expect(typeof (Lucide as Record<string, unknown>)[PLAY_MODE_META[mode].icon]).not.toBe('undefined')
    }
  })
})
