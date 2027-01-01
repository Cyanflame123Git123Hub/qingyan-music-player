/** 歌词→同名音频候选路径（.lrc 双击分流） */

import { describe, it, expect } from 'vitest'
import { audioCandidatesForLyric } from '@/utils/inferLyricPath'

describe('audioCandidatesForLyric', () => {
  it('按音频扩展名顺序返回同基名候选', () => {
    expect(audioCandidatesForLyric('E:\\Music\\起风了.lrc')).toEqual([
      'E:\\Music\\起风了.mp3',
      'E:\\Music\\起风了.flac',
      'E:\\Music\\起风了.wav',
      'E:\\Music\\起风了.ogg',
      'E:\\Music\\起风了.m4a',
      'E:\\Music\\起风了.aac',
      'E:\\Music\\起风了.wma',
      'E:\\Music\\起风了.opus',
      'E:\\Music\\起风了.ape',
      'E:\\Music\\起风了.dsf',
      'E:\\Music\\起风了.dff',
      'E:\\Music\\起风了.aiff',
      'E:\\Music\\起风了.alac',
      'E:\\Music\\起风了.mka',
      'E:\\Music\\起风了.m4b',
      'E:\\Music\\起风了.aif',
      'E:\\Music\\起风了.aifc',
      'E:\\Music\\起风了.oga',
      'E:\\Music\\起风了.wv',
      'E:\\Music\\起风了.tak',
      'E:\\Music\\起风了.tta',
      'E:\\Music\\起风了.mpc',
      'E:\\Music\\起风了.caf',
      'E:\\Music\\起风了.ac3',
      'E:\\Music\\起风了.dts',
    ])
  })

  it('大小写不敏感，共享同一基名', () => {
    expect(audioCandidatesForLyric('a.LRC')[0]).toBe('a.mp3')
  })

  it('非歌词路径或无路径返回空数组', () => {
    expect(audioCandidatesForLyric('a.mp3')).toEqual([])
    expect(audioCandidatesForLyric('')).toEqual([])
  })
})
