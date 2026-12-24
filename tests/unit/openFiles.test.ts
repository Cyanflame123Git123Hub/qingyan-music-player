/**
 * 文件关联（由操作系统转交音频文件）的解析与投递时序
 *
 * 覆盖两处曾在真实运行中静默失效的逻辑：
 * - 命令行参数里混有可执行文件路径与开关，只有音频扩展名才应被当作待打开文件
 * - 冷启动时文件早于渲染进程就绪到达，直接投递会被丢弃，必须暂存到就绪后再发
 */

import { describe, it, expect } from 'vitest'
import { audioFilesFromCommandLine, classifyCommandLineFiles, lyricFilesFromCommandLine, createOpenFileQueue } from '@main/open-files'

describe('audioFilesFromCommandLine', () => {
  it('只保留音频文件路径，剔除可执行文件、开关与非音频文件', () => {
    const argv = [
      'C:\\Program Files\\qingyan\\qingyan.exe',
      '--enable-logging',
      '-psn_0_123456',
      'E:\\Music\\起风了.mp3',
      'E:\\Music\\song.FLAC',
      'E:\\Music\\lyric.lrc',
      'E:\\Music\\cover.jpg',
    ]
    expect(audioFilesFromCommandLine(argv)).toEqual([
      'E:\\Music\\起风了.mp3',
      'E:\\Music\\song.FLAC',
    ])
  })

  it('音频扩展名大小写不敏感', () => {
    expect(audioFilesFromCommandLine(['a.Mp3', 'b.OGG'])).toEqual(['a.Mp3', 'b.OGG'])
  })

  it('没有任何音频参数时返回空数组', () => {
    expect(audioFilesFromCommandLine(['qingyan.exe', '--dev'])).toEqual([])
  })
})

describe('classifyCommandLineFiles 音频/歌词分流', () => {
  it('音频与 .lrc 分别归类，忽略可执行文件、开关与非媒体文件', () => {
    const argv = [
      'C:\\Program Files\\qingyan\\qingyan.exe',
      '--enable-logging',
      'E:\\Music\\起风了.mp3',
      'E:\\Music\\起风了.lrc',
      'E:\\Music\\song.FLAC',
      'E:\\Music\\cover.jpg',
    ]
    expect(classifyCommandLineFiles(argv)).toEqual({
      audio: ['E:\\Music\\起风了.mp3', 'E:\\Music\\song.FLAC'],
      lyric: ['E:\\Music\\起风了.lrc'],
      cue: [],
    })
    expect(lyricFilesFromCommandLine(argv)).toEqual(['E:\\Music\\起风了.lrc'])
  })

  it('仅有 .lrc 时音频队列为空，不会进入播放链路', () => {
    expect(classifyCommandLineFiles(['E:\\Music\\lyric.LRC'])).toEqual({
      audio: [],
      lyric: ['E:\\Music\\lyric.LRC'],
      cue: [],
    })
  })

  it('.cue 分轨索引单独归类：不进播放队列，交由调用方提示暂不支持', () => {
    expect(classifyCommandLineFiles(['E:\\Music\\专辑.cue', 'E:\\Music\\专辑.flac'])).toEqual({
      audio: ['E:\\Music\\专辑.flac'],
      lyric: [],
      cue: ['E:\\Music\\专辑.cue'],
    })
  })
})

describe('createOpenFileQueue 投递时序', () => {
  it('渲染进程未就绪时先暂存，就绪后一次性投递', () => {
    const delivered: string[][] = []
    const queue = createOpenFileQueue((files) => delivered.push(files))

    queue.push(['a.mp3'])
    // 未就绪：此时投递会被渲染端丢弃，因此不应发出
    expect(delivered).toEqual([])

    queue.markReady()
    expect(delivered).toEqual([['a.mp3']])
  })

  it('就绪前多次到达的文件合并为一次投递', () => {
    const delivered: string[][] = []
    const queue = createOpenFileQueue((files) => delivered.push(files))

    queue.push(['a.mp3'])
    queue.push(['b.mp3', 'c.mp3'])
    queue.markReady()

    expect(delivered).toEqual([['a.mp3', 'b.mp3', 'c.mp3']])
  })

  it('就绪后到达的文件立即投递', () => {
    const delivered: string[][] = []
    const queue = createOpenFileQueue((files) => delivered.push(files))

    queue.markReady()
    queue.push(['a.mp3'])

    expect(delivered).toEqual([['a.mp3']])
  })

  it('空数组不触发投递', () => {
    const delivered: string[][] = []
    const queue = createOpenFileQueue((files) => delivered.push(files))

    queue.markReady()
    queue.push([])

    expect(delivered).toEqual([])
  })

  it('就绪不重复投递已发出的批次', () => {
    const delivered: string[][] = []
    const queue = createOpenFileQueue((files) => delivered.push(files))

    queue.push(['a.mp3'])
    queue.markReady()
    queue.markReady()

    expect(delivered).toEqual([['a.mp3']])
  })
})