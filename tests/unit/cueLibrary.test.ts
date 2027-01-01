/**
 * CUE 扩充（主进程）测试
 *
 * 用真实临时目录 + 注入读文件/时长探测，覆盖：文本解码（UTF-8 BOM / UTF-16LE / GBK）、
 * FILE 引用解析（直连 / 大小写不敏感扩展名替换 / 同目录兜底）、末轨时长补齐、
 * 缺失音频时的失败返回、多 FILE 与无效曲目过滤。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  decodeCueBuffer,
  resolveCueAudioFile,
  expandCueFile,
} from '@main/cue-library'

const dirs: string[] = []
function makeDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'cue-test-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const CUE_TEXT = `REM GENRE Rock
REM DATE 1999
PERFORMER "Band"
TITLE "Album"
FILE "album.flac" WAVE
  TRACK 01 AUDIO
    TITLE "First"
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    TITLE "Second"
    INDEX 01 02:00:00
  TRACK 03 AUDIO
    INDEX 01 04:00:00
`

describe('decodeCueBuffer', () => {
  it('UTF-8 BOM / UTF-16LE / 严格 UTF-8', () => {
    const utf8 = new TextEncoder().encode('TITLE "中文"')
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8])
    expect(decodeCueBuffer(withBom)).toBe('TITLE "中文"')
    const utf16Bytes: number[] = [0xff, 0xfe]
    for (const ch of 'TITLE "Hi"') {
      utf16Bytes.push(ch.charCodeAt(0) & 0xff, (ch.charCodeAt(0) >> 8) & 0xff)
    }
    expect(decodeCueBuffer(new Uint8Array(utf16Bytes))).toBe('TITLE "Hi"')
    expect(decodeCueBuffer(utf8)).toBe('TITLE "中文"')
  })

  it('非合法 UTF-8 时按 GB18030 兜底（中文老 CUE）', () => {
    // GBK: "标题" = b1 ea cc e2
    const gbk = new Uint8Array([0xb1, 0xea, 0xcc, 0xe2])
    expect(decodeCueBuffer(gbk)).toBe('标题')
  })
})

describe('resolveCueAudioFile', () => {
  it('优先直连 FILE 引用；不存在时按同名替换扩展名 / 目录内唯一音频兜底', () => {
    const dir = makeDir()
    writeFileSync(join(dir, 'album.flac'), 'x')
    expect(resolveCueAudioFile(join(dir, 'a.cue'), 'album.flac')).toBe(join(dir, 'album.flac'))

    writeFileSync(join(dir, 'other.wav'), 'x')
    // 引用名不存在但同名不同扩展名存在（全大写 FILE 引用需跨 Windows/Linux 大小写不敏感命中）
    expect(resolveCueAudioFile(join(dir, 'a.cue'), 'ALBUM.FLAC')).toBe(join(dir, 'album.flac'))
    // 子目录引用不存在时回退到基名
    expect(resolveCueAudioFile(join(dir, 'a.cue'), 'sub/album.flac')).toBe(join(dir, 'album.flac'))
  })

  it('无可用引用返回 null', () => {
    const dir = makeDir()
    mkdirSync(join(dir, 'sub'))
    expect(resolveCueAudioFile(join(dir, 'a.cue'), 'nope.flac')).toBeNull()
  })
})

describe('expandCueFile', () => {
  it('展开曲目：末轨用探测到的总时长补齐，元数据与起止秒正确', async () => {
    const dir = makeDir()
    const cuePath = join(dir, 'album.cue')
    writeFileSync(cuePath, CUE_TEXT)
    writeFileSync(join(dir, 'album.flac'), 'audio')
    const res = await expandCueFile(cuePath, {
      probeDurations: async (paths) => {
        expect(paths).toEqual([join(dir, 'album.flac')])
        return { [join(dir, 'album.flac')]: 360 }
      },
    })
    expect(res.ok).toBe(true)
    expect(res.tracks).toHaveLength(3)
    expect(res.tracks[0]).toMatchObject({
      audioPath: join(dir, 'album.flac'), trackNo: 1, title: 'First', artist: 'Band',
      album: 'Album', genre: 'Rock', year: 1999, startSec: 0, endSec: 120,
    })
    expect(res.tracks[1].startSec).toBe(120)
    expect(res.tracks[1].endSec).toBe(240)
    expect(res.tracks[2].title).toBe('Track 03')
    expect(res.tracks[2].startSec).toBe(240)
    expect(res.tracks[2].endSec).toBe(360)
  })

  it('探测失败时末轨 endSec=0（表示播到文件尾），前序曲目仍正常', async () => {
    const dir = makeDir()
    const cuePath = join(dir, 'album.cue')
    writeFileSync(cuePath, CUE_TEXT)
    writeFileSync(join(dir, 'album.flac'), 'audio')
    const res = await expandCueFile(cuePath, { probeDurations: async () => ({}) })
    expect(res.ok).toBe(true)
    expect(res.tracks.map((t) => t.endSec)).toEqual([120, 240, 0])
  })

  it('CUE 引用的音频缺失且无兜底时返回 ok=false，不抛异常', async () => {
    const dir = makeDir()
    const cuePath = join(dir, 'album.cue')
    writeFileSync(cuePath, CUE_TEXT)
    const res = await expandCueFile(cuePath, { probeDurations: async () => ({}) })
    expect(res.ok).toBe(false)
    expect(res.error).toContain('未找到')
    expect(res.tracks).toEqual([])
  })

  it('CUE 无 FILE 行时按同目录同名 / 唯一音频兜底', async () => {
    const dir = makeDir()
    const cuePath = join(dir, 'album.cue')
    writeFileSync(cuePath, `TITLE "NoFile"\nTRACK 01 AUDIO\n  TITLE "Only"\n  INDEX 01 00:00:00\n`)
    writeFileSync(join(dir, 'album.wav'), 'x')
    const res = await expandCueFile(cuePath, { probeDurations: async () => ({ [join(dir, 'album.wav')]: 200 }) })
    expect(res.ok).toBe(true)
    expect(res.tracks[0]).toMatchObject({
      audioPath: join(dir, 'album.wav'), title: 'Only', album: 'NoFile', startSec: 0, endSec: 200,
    })
  })

  it('空 CUE / 不存在文件 / 无曲目均返回 ok=false', async () => {
    const dir = makeDir()
    const empty = join(dir, 'empty.cue')
    writeFileSync(empty, '')
    expect((await expandCueFile(empty)).ok).toBe(false)
    expect((await expandCueFile(join(dir, 'missing.cue'))).ok).toBe(false)
    const noTrack = join(dir, 'nt.cue')
    writeFileSync(noTrack, 'TITLE "x"\n')
    expect((await expandCueFile(noTrack)).ok).toBe(false)
  })

  it('起点非法的曲目被过滤（下一轨起点早于当前轨）', async () => {
    const dir = makeDir()
    const cuePath = join(dir, 'bad.cue')
    writeFileSync(cuePath, `FILE "a.flac" WAVE
  TRACK 01 AUDIO
    INDEX 01 00:10:00
  TRACK 02 AUDIO
    INDEX 01 00:05:00
`)
    writeFileSync(join(dir, 'a.flac'), 'x')
    const res = await expandCueFile(cuePath, { probeDurations: async () => ({ [join(dir, 'a.flac')]: 100 }) })
    // 第一轨 end=5 < start=10 被过滤；第二轨起点 5、终点 100 保留
    expect(res.ok).toBe(true)
    expect(res.tracks).toHaveLength(1)
    expect(res.tracks[0].trackNo).toBe(2)
    expect(res.tracks[0].startSec).toBe(5)
  })
})
