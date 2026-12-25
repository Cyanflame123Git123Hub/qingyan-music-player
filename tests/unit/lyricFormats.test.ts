/** M1：歌词格式单一真源与扩展名副本收敛单测 */

import { describe, it, expect } from 'vitest'
import {
  LYRIC_EXTS,
  EDITABLE_LYRIC_EXTS,
  EXTRACTABLE_LYRIC_EXTS,
  isLyricFile,
  isEditableLyric,
  isExtractableLyric,
  lyricExtensionOf,
} from '../../src/shared/lyric-formats'
import { inferLyricPathCandidates, audioCandidatesForLyric } from '@/utils/inferLyricPath'
import { classifyCommandLineFiles } from '@main/open-files'

describe('shared/lyric-formats 五种格式判定', () => {
  it('扩展名单源与优先级', () => {
    expect(LYRIC_EXTS).toEqual(['.lrc', '.txt', '.docx', '.pdf', '.md'])
    expect(EDITABLE_LYRIC_EXTS).toEqual(['.lrc', '.txt', '.md'])
    expect(EXTRACTABLE_LYRIC_EXTS).toEqual(['.docx', '.pdf'])
  })

  it('大小写不敏感，非歌词扩展名返回 false', () => {
    expect(['a.lrc', 'a.LRC', 'a.txt', 'a.docx', 'a.PDF', 'a.md'].every(isLyricFile)).toBe(true)
    expect(isLyricFile('a.mp3')).toBe(false)
    expect(isLyricFile('a.doc')).toBe(false)
    expect(lyricExtensionOf('E:/Music/歌.LRC')).toBe('.lrc')
    expect(lyricExtensionOf('E:/Music/歌.mp3')).toBe('')
  })

  it('可读写与只读提取互斥且完备', () => {
    expect(['a.lrc', 'a.txt', 'a.md'].every(isEditableLyric)).toBe(true)
    expect(['a.docx', 'a.pdf'].every(isExtractableLyric)).toBe(true)
    expect(isEditableLyric('a.docx')).toBe(false)
    expect(isExtractableLyric('a.txt')).toBe(false)
  })
})

describe('候选推断与命令行分流复用共享判定', () => {
  it('同名歌词候选按共享可读写格式优先级生成', () => {
    expect(inferLyricPathCandidates('E:/Music/a.mp3')).toEqual([
      'E:/Music/a.lrc',
      'E:/Music/a.txt',
      'E:/Music/a.md',
    ])
  })

  it('五种歌词均可反推同名音频，.docx/.pdf 不返回空', () => {
    for (const ext of LYRIC_EXTS) {
      expect(audioCandidatesForLyric(`E:/Music/a${ext}`)[0]).toBe('E:/Music/a.mp3')
    }
  })

  it('命令行分流不劫持 .docx / .pdf，仅接可读写歌词', () => {
    const out = classifyCommandLineFiles([
      'a.mp3', 'a.lrc', 'a.txt', 'a.docx', 'a.pdf', 'a.md', 'a.cue',
    ])
    expect(out.audio).toEqual(['a.mp3'])
    expect(out.lyric).toEqual(['a.lrc', 'a.txt', 'a.md'])
    expect(out.cue).toEqual(['a.cue'])
  })
})
