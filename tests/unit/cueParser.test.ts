/**
 * CUE Sheet 解析测试
 *
 * 判别力：曲目起点（INDEX 01）/ 终点（下一轨起点或文件总时长）、
 * 多 FILE、专辑级与曲目级元数据继承、时间格式（75 帧/秒）换算错误会直接
 * 导致虚拟曲目起止错位、切歌点偏移。
 */
import { describe, it, expect } from 'vitest'
import {
  parseCueSheet,
  parseCueValue,
  parseCueFile,
  cueTimeToSeconds,
} from '../../src/shared/cue'

const CUE = `REM GENRE Pop
REM DATE 2006
REM COMMENT "exact copy"
PERFORMER "周杰伦"
TITLE "依然范特西"
FILE "album.flac" WAVE
  TRACK 01 AUDIO
    TITLE "夜的第七章"
    PERFORMER "周杰伦/潘儿"
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    TITLE "听妈妈的话"
    INDEX 00 03:50:00
    INDEX 01 03:52:30
  TRACK 03 AUDIO
    INDEX 01 08:00:00
`

describe('parseCueValue / parseCueFile / cueTimeToSeconds', () => {
  it('引号字段去引号，未加引号取原值', () => {
    expect(parseCueValue('"Hello World"')).toBe('Hello World')
    expect(parseCueValue('  plain title ')).toBe('plain title')
    expect(parseCueValue('""')).toBe('')
  })

  it('FILE 行：带引号与不带引号都能取出文件名', () => {
    expect(parseCueFile('"a b.flac" WAVE')).toBe('a b.flac')
    expect(parseCueFile('image.wav WAVE')).toBe('image.wav')
    expect(parseCueFile('"escaped.flac" MP3')).toBe('escaped.flac')
  })

  it('MM:SS:FF 按 75 帧/秒换算，非法格式/越界返回 null', () => {
    expect(cueTimeToSeconds('01:02:03')).toBeCloseTo(62 + 3 / 75, 6)
    expect(cueTimeToSeconds('00:00:00')).toBe(0)
    expect(cueTimeToSeconds('00:60:00')).toBeNull()
    expect(cueTimeToSeconds('00:01:75')).toBeNull()
    expect(cueTimeToSeconds('abc')).toBeNull()
  })
})

describe('parseCueSheet', () => {
  it('解析专辑与曲目元数据，单 FILE 内终点为下一轨起点', () => {
    const sheet = parseCueSheet(CUE, { 'album.flac': 600 })
    expect(sheet.title).toBe('依然范特西')
    expect(sheet.performer).toBe('周杰伦')
    expect(sheet.genre).toBe('Pop')
    expect(sheet.year).toBe(2006)
    expect(sheet.comment).toBe('exact copy')
    expect(sheet.files).toEqual(['album.flac'])
    expect(sheet.tracks).toHaveLength(3)

    expect(sheet.tracks[0]).toMatchObject({
      number: 1, title: '夜的第七章', performer: '周杰伦/潘儿',
      file: 'album.flac', startSec: 0, endSec: 232.4,
    })
    // INDEX 01 优先于 INDEX 00（3:52.30 = 232.4s）
    expect(sheet.tracks[1].startSec).toBeCloseTo(232.4, 6)
    expect(sheet.tracks[1].performer).toBe('周杰伦') // 继承专辑 PERFORMER
    expect(sheet.tracks[1].endSec).toBe(480)
    // 无 TITLE 时回退 Track NN；末轨终点取文件总时长
    expect(sheet.tracks[2].title).toBe('Track 03')
    expect(sheet.tracks[2].startSec).toBe(480)
    expect(sheet.tracks[2].endSec).toBe(600)
  })

  it('未提供总时长时末轨 endSec 为 null（由播放层播到文件尾）', () => {
    const sheet = parseCueSheet(CUE)
    expect(sheet.tracks[2].endSec).toBeNull()
  })

  it('多 FILE：每个文件最后一轨用该文件的时长，不串到下一个文件', () => {
    const cue = `TITLE "双碟"
FILE "disc1.flac" WAVE
  TRACK 01 AUDIO
    TITLE "D1T1"
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    TITLE "D1T2"
    INDEX 01 02:00:00
FILE "disc2.flac" WAVE
  TRACK 01 AUDIO
    TITLE "D2T1"
    INDEX 01 00:00:00
`
    const sheet = parseCueSheet(cue, { 'disc1.flac': 300, 'disc2.flac': 200 })
    expect(sheet.tracks).toHaveLength(3)
    expect(sheet.tracks[0].endSec).toBe(120)
    expect(sheet.tracks[1].endSec).toBe(300)
    expect(sheet.tracks[2].file).toBe('disc2.flac')
    expect(sheet.tracks[2].endSec).toBe(200)
  })

  it('无 FILE / 只有 INDEX 00 / 空文本等边界情况安全处理', () => {
    expect(parseCueSheet('').tracks).toEqual([])
    const cue = `TRACK 01 AUDIO
  INDEX 00 00:05:00
`
    const sheet = parseCueSheet(cue)
    expect(sheet.tracks[0].startSec).toBeCloseTo(5, 6)
    expect(sheet.tracks[0].file).toBe('')
    expect(sheet.tracks[0].endSec).toBeNull()
  })

  it('未知命令与畸形行被忽略，不抛异常', () => {
    const cue = `GARBAGE LINE
TRACK abc AUDIO
TRACK 02 AUDIO
  INDEX 99 00:01:00
  INDEX 01 00:02:00
  FLAGS DCP
`
    const sheet = parseCueSheet(cue)
    expect(sheet.tracks).toHaveLength(1)
    expect(sheet.tracks[0].number).toBe(2)
    expect(sheet.tracks[0].startSec).toBe(2)
  })
})
