/**
 * 音频格式单一真源（src/shared/audio-formats.ts）
 *
 * 这些用例是「白名单不许再散落副本」的守门人：
 * - 扫描 / 监听 / 双击 / 歌词 / 封面 / MIME 全部从这里派生，任一处自带副本都会
 *   在新增格式时漂移，故此处同时校验 package.json 的 Windows 文件关联；
 * - MIME 必须覆盖白名单里的每一种扩展名（漏一项 → <audio> 拿不到 Content-Type）。
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import {
  AUDIO_EXTS,
  AUDIO_MIME,
  CUE_UNSUPPORTED_HINT,
  TAIL_TAG_EXTS,
  audioMimeOf,
  extensionOf,
  isAudioFile,
  isCueFile,
  prefersTailTags,
} from '../../src/shared/audio-formats'
import { classifyCommandLineFiles } from '@main/open-files'
import { AUDIO_EXTS as SCAN_AUDIO_EXTS } from '@main/scanAudio'
import { inferLyricPathCandidates } from '@/utils/inferLyricPath'
import { inferCoverCandidates } from '@/utils/inferCoverPath'

const pkg = JSON.parse(
  readFileSync(resolve(process.cwd(), 'package.json'), 'utf8'),
) as {
  build: {
    fileAssociations: Array<{ ext: string; mimeType?: string }>
    win: { fileAssociations: Array<{ ext: string }> }
  }
}

describe('AUDIO_EXTS 白名单', () => {
  it('覆盖 8 种常见格式与新增 6 种无损 / DSD 格式', () => {
    for (const ext of [
      '.mp3', '.flac', '.wav', '.ogg', '.m4a', '.aac', '.wma', '.opus',
      '.ape', '.dsf', '.dff', '.aiff', '.alac', '.mka',
    ]) {
      expect(AUDIO_EXTS).toContain(ext)
    }
  })

  it('只收录音频：封面 / 歌词 / 视频 / CUE 索引都不在白名单内', () => {
    for (const ext of ['.jpg', '.png', '.webp', '.lrc', '.txt', '.cue', '.mp4', '.m4v', '.json']) {
      expect(AUDIO_EXTS).not.toContain(ext)
    }
  })

  it('扩展名一律带点且小写（避免跨链路比较时格式不一致）', () => {
    for (const ext of AUDIO_EXTS) {
      expect(ext).toBe(ext.toLowerCase())
      expect(ext.startsWith('.')).toBe(true)
    }
  })
})

describe('extensionOf / isAudioFile', () => {
  it('大小写不敏感，Windows 与 POSIX 分隔符都能正确取扩展名', () => {
    expect(extensionOf('E:\\Music\\Track.MP3')).toBe('.mp3')
    expect(extensionOf('/music/track.Flac')).toBe('.flac')
    expect(isAudioFile('E:\\Music\\Track.APE')).toBe(true)
    expect(isAudioFile('/music/track.DSF')).toBe(true)
  })

  it('新增格式在双击 / 监听 / 扫描同一判定下视为音频', () => {
    for (const ext of ['.ape', '.dsf', '.dff', '.aiff', '.alac', '.mka']) {
      expect(isAudioFile(`/music/song${ext}`)).toBe(true)
    }
  })

  it('无扩展名 / 目录名含点 / 非音频一律判否', () => {
    expect(isAudioFile('/music/README')).toBe(false)
    expect(isAudioFile('/music/v1.2/track')).toBe(false)
    expect(isAudioFile('/music/cover.jpg')).toBe(false)
    expect(isAudioFile('/music/playlist.cue')).toBe(false)
    expect(isAudioFile('')).toBe(false)
  })

  it('目录名里的点不会被误当成扩展名', () => {
    expect(extensionOf('/music/album.2024/track')).toBe('')
    expect(extensionOf('E:\\music.mp3\\track')).toBe('')
  })
})

describe('CUE 分轨索引', () => {
  it('识别 .cue 但不当作音频（不入库、不播放）', () => {
    expect(isCueFile('/music/album.cue')).toBe(true)
    expect(isCueFile('/music/album.CUE')).toBe(true)
    expect(isAudioFile('/music/album.cue')).toBe(false)
    expect(isCueFile('/music/album.flac')).toBe(false)
  })

  it('提示文案说明「暂不支持」与处理建议', () => {
    expect(CUE_UNSUPPORTED_HINT).toContain('CUE 分轨暂不支持')
  })
})

describe('AUDIO_MIME', () => {
  it('白名单里每种扩展名都有 MIME（漏一项就会退化成 octet-stream）', () => {
    for (const ext of AUDIO_EXTS) {
      expect(AUDIO_MIME[ext]).toBeTruthy()
      expect(AUDIO_MIME[ext]).not.toBe('application/octet-stream')
    }
  })

  it('常见容器映射到预期 MIME', () => {
    expect(audioMimeOf('/music/a.mp3')).toBe('audio/mpeg')
    expect(audioMimeOf('/music/a.flac')).toBe('audio/flac')
    expect(audioMimeOf('/music/a.m4a')).toBe('audio/mp4')
    expect(audioMimeOf('/music/a.opus')).toBe('audio/ogg')
    expect(audioMimeOf('/music/a.MKA')).toBe('audio/x-matroska')
  })

  it('非白名单格式回退 octet-stream', () => {
    expect(audioMimeOf('/music/cover.jpg')).toBe('application/octet-stream')
    expect(audioMimeOf('/music/noext')).toBe('application/octet-stream')
  })
})

describe('尾部标签格式（APE / AIFF / DSF / MKA）', () => {
  it('标签常驻尾部的格式单独标记，且都属于白名单', () => {
    for (const ext of ['.ape', '.aiff', '.dsf', '.dff', '.mka'] as const) {
      expect(TAIL_TAG_EXTS).toContain(ext)
      expect(AUDIO_EXTS).toContain(ext)
    }
    // 头部就能拿到标签的格式不该走尾部回退（避免多一次 I/O）
    for (const ext of ['.mp3', '.flac', '.m4a', '.ogg']) {
      expect(prefersTailTags(`/music/a${ext}`)).toBe(false)
    }
    expect(prefersTailTags('/music/a.APE')).toBe(true)
    expect(prefersTailTags('/music/a.aiff')).toBe(true)
    expect(prefersTailTags('/music/cover.jpg')).toBe(false)
  })
})

describe('五链路对新格式一致（扫描 / 双击 / 歌词 / 封面 / 监听）', () => {
  it('白名单里每个扩展名在全部链路都被当作音频', () => {
    for (const ext of AUDIO_EXTS) {
      const path = `E:\\Music\\track${ext}`
      // 扫描（主进程 scanAudio 直接复用同一只读集合，监听同源）
      expect(SCAN_AUDIO_EXTS.has(ext)).toBe(true)
      // 双击 / 命令行打开
      expect(classifyCommandLineFiles([path]).audio).toEqual([path])
      // 歌词同名推断
      expect(inferLyricPathCandidates(path)[0]).toBe(`E:\\Music\\track.lrc`)
      // 封面同名推断
      expect(inferCoverCandidates(path)[0]).toBe(`E:\\Music\\track.jpg`)
    }
  })
})

describe('文件关联与白名单一致', () => {
  it('package.json build.win.fileAssociations 的音频 ext 恰好等于 AUDIO_EXTS（另有 .lrc 歌词）', () => {
    const assocExps = pkg.build.win.fileAssociations.map((a) => a.ext.toLowerCase())
    const audioAssoc = assocExps.filter((ext) => ext !== 'lrc').sort()
    const expected = AUDIO_EXTS.map((ext) => ext.slice(1)).sort()
    expect(audioAssoc).toEqual(expected)
    expect(assocExps).toContain('lrc')
  })

  it('macOS / Linux 的顶层 fileAssociations 与 Windows 完全同源', () => {
    const top = pkg.build.fileAssociations.map((a) => a.ext.toLowerCase()).sort()
    const win = pkg.build.win.fileAssociations.map((a) => a.ext.toLowerCase()).sort()
    expect(top).toEqual(win)
  })

  it('跨平台 MIME 与 AUDIO_MIME 一致（.lrc 用 text/plain）', () => {
    for (const assoc of pkg.build.fileAssociations) {
      if (assoc.ext === 'lrc') {
        expect(assoc.mimeType).toBe('text/plain')
        continue
      }
      expect(assoc.mimeType).toBe(AUDIO_MIME[`.${assoc.ext.toLowerCase()}`])
    }
  })
})
