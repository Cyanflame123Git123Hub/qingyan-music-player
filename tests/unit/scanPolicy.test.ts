/**
 * 扫描策略测试：目录排除与「不可扫描目录不能添加」
 */

import { describe, it, expect } from 'vitest'
import {
  AUDIO_FILE_EXTS,
  checkMusicRootPath,
  isExcludedDirName,
  isMusicAppDirName,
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

  it('识别常见聊天 / 语音软件目录（语音消息不是音乐）', () => {
    for (const name of [
      'WeChat Files', 'xwechat_files', 'WeChat', 'WXWork',
      'Tencent Files', 'QQ', 'QQNT', 'DingTalk', 'Feishu', 'Lark',
      'Slack', 'Discord', 'Telegram Desktop', 'WhatsApp', 'Signal', 'Skype', 'Messenger',
      'AliWangWang',
    ]) {
      expect(isExcludedDirName(name), name).toBe(true)
    }
  })

  it('识别 E2E 测试夹具音频目录（避免临时 dflt-*/rt-* 文件入库）', () => {
    for (const name of ['.e2e-music', '.e2e-music-short', '.E2E-MUSIC']) {
      expect(isExcludedDirName(name), name).toBe(true)
    }
  })

  it('不误伤普通音乐目录名（含与聊天软件相似的名称）', () => {
    for (const name of [
      'Music', '我的音乐', 'Albums', '2024', '周杰伦', 'Disc 1',
      'QQMusic', 'QQ音乐', 'Tencent Music', 'WeChat Music',
    ]) {
      expect(isExcludedDirName(name), name).toBe(false)
    }
  })

  it('音乐软件目录一律放行（即使名字里带聊天软件关键字）', () => {
    for (const name of [
      'QQMusic', 'CloudMusic', '网易云音乐', 'KuGou', '酷狗音乐', 'Kuwo',
      'Spotify', 'Apple Music', 'foobar2000', 'MusicBee', '咪咕音乐',
    ]) {
      expect(isMusicAppDirName(name), name).toBe(true)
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

  it('拒绝聊天软件目录及其子目录（语音消息目录不能当音乐库）', () => {
    for (const p of [
      'C:\\Users\\me\\Documents\\WeChat Files',
      'C:\\Users\\me\\Documents\\WeChat Files\\wxid_abc\\FileStorage\\File',
      'C:\\Users\\me\\Documents\\Tencent Files\\123456\\FileRecv',
      'C:\\Users\\me\\AppData\\Roaming\\Telegram Desktop',
    ]) {
      expect(checkMusicRootPath(p).ok, p).toBe(false)
    }
    // 同名前缀的音乐目录不受影响
    expect(checkMusicRootPath('E:\\QQMusic').ok).toBe(true)
    // 放行只针对音乐软件目录本身，聊天目录里的同名子目录仍然不可添加
    expect(checkMusicRootPath('C:\\Users\\me\\Documents\\WeChat Files\\QQMusic').ok).toBe(false)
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
