/**
 * 扫描策略测试：目录排除与「不可扫描目录不能添加」
 */

import { describe, it, expect } from 'vitest'
import {
  AUDIO_FILE_EXTS,
  checkMusicRootPath,
  isExcludedDirName,
} from '../../src/shared/scanPolicy'

describe('AUDIO_FILE_EXTS 音频白名单', () => {
  it('只包含音频格式（封面 / 歌词 / 视频一律不在扫描范围内）', () => {
    expect([...AUDIO_FILE_EXTS].sort()).toEqual(
      ['.aac', '.flac', '.m4a', '.mp3', '.ogg', '.opus', '.wav', '.wma'].sort(),
    )
    for (const ext of ['.jpg', '.png', '.lrc', '.txt', '.mp4', '.m4v', '.json', '.db']) {
      expect(AUDIO_FILE_EXTS).not.toContain(ext)
    }
  })
})

describe('isExcludedDirName 目录排除', () => {
  it('识别系统 / 程序 / 回收站 / 依赖目录（大小写不敏感）', () => {
    for (const name of [
      'Windows', 'System32', 'WinSxS', 'Program Files', 'ProgramData',
      'AppData', '$RECYCLE.BIN', 'System Volume Information',
      'node_modules', '.git', '__pycache__',
    ]) {
      expect(isExcludedDirName(name), name).toBe(true)
    }
  })

  it('不误伤普通音乐目录名', () => {
    for (const name of ['Music', '我的音乐', 'Albums', '2024', '周杰伦', 'Disc 1']) {
      expect(isExcludedDirName(name), name).toBe(false)
    }
  })
})

describe('checkMusicRootPath 可添加性判定', () => {
  it('拒绝整个磁盘（含正斜杠写法）', () => {
    for (const p of ['C:\\', 'D:/', '/']) {
      const r = checkMusicRootPath(p)
      expect(r.ok, p).toBe(false)
      if (!r.ok) expect(r.reason).toContain('整个磁盘')
    }
  })

  it('拒绝系统目录及其子目录', () => {
    for (const p of ['C:\\Windows', 'C:\\Windows\\System32', 'D:\\$RECYCLE.BIN', 'E:\\Music\\node_modules']) {
      const r = checkMusicRootPath(p)
      expect(r.ok, p).toBe(false)
      if (!r.ok) expect(r.reason).toContain('系统或程序目录')
    }
  })

  it('拒绝相对路径与空值', () => {
    expect(checkMusicRootPath('music').ok).toBe(false)
    expect(checkMusicRootPath('').ok).toBe(false)
    expect(checkMusicRootPath('   ').ok).toBe(false)
  })

  it('放行普通音乐文件夹', () => {
    for (const p of ['E:\\Music', 'E:\\Music\\周杰伦', 'D:/Songs/2024', 'E:\\音乐 收藏']) {
      expect(checkMusicRootPath(p).ok, p).toBe(true)
    }
  })
})
