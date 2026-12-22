/**
 * 听歌日记（创建 / 编辑 / 图片 / 曲库嵌入歌曲）单元测试
 *
 * 覆盖：
 * - validateDiaryEntry：标题与感想必填、长度上限、图片格式/数量/体积、歌曲数量
 * - dataUrlBytes / searchLibrarySongs / toDiarySongRef
 * - diaryStore.saveDiaryEntry / updateDiaryPost：字段归一化、去重、日历事件、编辑保留元信息
 * - 向后兼容：publishPost 仍可创建纯文字灵感帖
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { useDiaryStore, todayKey } from '@/stores/diaryStore'
import {
  dataUrlBytes,
  DIARY_LIMITS,
  searchLibrarySongs,
  toDiarySongRef,
  validateDiaryEntry,
  type DiaryEntryInput,
} from '@/utils/diaryEntry'
import type { DiarySongRef, Song } from '@/types'

/** 构造合法的小体积 JPEG dataURL（约 100 字节内） */
function tinyImage(): string {
  return 'data:image/jpeg;base64,' + 'A'.repeat(120)
}

function song(title: string, artist = 'A', path = `/${title}.mp3`): Song {
  return {
    id: `id_${path}`,
    path,
    title,
    artist,
    album: 'AL',
    duration: 180,
    addedAt: 1,
    updatedAt: 1,
  }
}

function ref(title: string, path = `/${title}.mp3`): DiarySongRef {
  return { path, title, artist: 'A', album: 'AL', duration: 180 }
}

function validInput(patch: Partial<DiaryEntryInput> = {}): DiaryEntryInput {
  return { title: '夜跑听歌', content: '鼓点像心跳', ...patch }
}

function reset(): void {
  useDiaryStore.setState({ dailyRecords: {}, posts: [], calendarEvents: {} })
}

describe('validateDiaryEntry', () => {
  it('合法输入无错误', () => {
    expect(validateDiaryEntry(validInput({ images: [tinyImage()], songs: [ref('s1')] }))).toEqual({})
  })

  it('标题与感想为必填项（空白不通过）', () => {
    const e = validateDiaryEntry({ title: '  ', content: '\n ' })
    expect(e.title).toBeTruthy()
    expect(e.content).toBeTruthy()
  })

  it('标题 / 感想超过字数上限报错', () => {
    const e = validateDiaryEntry({
      title: '字'.repeat(DIARY_LIMITS.titleMax + 1),
      content: '感'.repeat(DIARY_LIMITS.contentMax + 1),
    })
    expect(e.title).toContain('最多')
    expect(e.content).toContain('最多')
  })

  it('图片数量、格式与体积约束', () => {
    expect(validateDiaryEntry(validInput({ images: Array(7).fill(tinyImage()) })).images).toContain('最多')
    expect(validateDiaryEntry(validInput({ images: ['data:image/svg+xml;base64,AAAA'] })).images).toContain('无效')
    const big = 'data:image/png;base64,' + 'A'.repeat(DIARY_LIMITS.imageMaxBytes * 2)
    expect(validateDiaryEntry(validInput({ images: [big] })).images).toContain('过大')
  })

  it('嵌入歌曲数量上限与信息完整性', () => {
    const many = Array.from({ length: 11 }, (_, i) => ref(`s${i}`))
    expect(validateDiaryEntry(validInput({ songs: many })).songs).toContain('最多')
    expect(validateDiaryEntry(validInput({ songs: [{ path: '', title: '', artist: '', album: '', duration: 0 }] })).songs).toContain('不完整')
  })
})

describe('diaryEntry 工具函数', () => {
  it('dataUrlBytes 估算 base64 解码字节', () => {
    expect(dataUrlBytes('data:image/jpeg;base64,' + 'AAAA')).toBe(3)
    expect(dataUrlBytes('no-comma')).toBe(0)
  })

  it('searchLibrarySongs 按标题/歌手/专辑不区分大小写搜索', () => {
    const list = [song('晴天', '周杰伦'), song('Night', 'Norah'), song('AlbumX', 'ArtistY', '/ax.mp3')]
    list[2].album = 'Blue Moon'
    expect(searchLibrarySongs(list, '晴天')).toHaveLength(1)
    expect(searchLibrarySongs(list, 'norah')).toHaveLength(1)
    expect(searchLibrarySongs(list, 'moon')).toHaveLength(1)
    expect(searchLibrarySongs(list, '  ')).toHaveLength(3)
    expect(searchLibrarySongs(list, '不存在')).toHaveLength(0)
  })

  it('toDiarySongRef 保留封面与播放字段', () => {
    const s = song('晴天')
    s.cover = '/covers/qingtian.jpg'
    expect(toDiarySongRef(s)).toMatchObject({
      path: s.path, title: '晴天', artist: 'A', album: 'AL', duration: 180, cover: s.cover,
    })
  })
})

describe('saveDiaryEntry / updateDiaryPost', () => {
  beforeEach(reset)

  it('创建完整日记：写入标题/感想/心情/图片/歌曲与日历事件', () => {
    const img = tinyImage()
    const s = ref('晴天')
    const post = useDiaryStore.getState().saveDiaryEntry(validInput({
      mood: '感动', images: [img], songs: [s],
    }))
    expect(post).not.toBeNull()
    expect(post).toMatchObject({
      date: todayKey(), title: '夜跑听歌', content: '鼓点像心跳', mood: '感动',
      images: [img], songs: [s],
    })
    expect(post!.updatedAt).toBeUndefined()
    expect(useDiaryStore.getState().posts).toHaveLength(1)
    const events = useDiaryStore.getState().calendarEvents[todayKey()]
    expect(events?.some((e) => e.label.includes('夜跑听歌'))).toBe(true)
  })

  it('校验失败返回 null 且不入库', () => {
    expect(useDiaryStore.getState().saveDiaryEntry({ title: '只有标题', content: '  ' })).toBeNull()
    expect(useDiaryStore.getState().posts).toHaveLength(0)
  })

  it('图片与嵌入歌曲按值去重', () => {
    const img = tinyImage()
    const s = ref('晴天')
    const post = useDiaryStore.getState().saveDiaryEntry(validInput({
      images: [img, img], songs: [s, s],
    }))
    expect(post!.images).toHaveLength(1)
    expect(post!.songs).toHaveLength(1)
  })

  it('编辑日记：保留 id/date/createdAt，刷新内容与 updatedAt', () => {
    const created = useDiaryStore.getState().saveDiaryEntry(validInput())!
    const updated = useDiaryStore.getState().updateDiaryPost(created.id, validInput({
      title: '新标题', content: '新感想', songs: [ref('稻香')],
    }))
    expect(updated).not.toBeNull()
    expect(updated!.id).toBe(created.id)
    expect(updated!.date).toBe(created.date)
    expect(updated!.createdAt).toBe(created.createdAt)
    expect(updated!.title).toBe('新标题')
    expect(updated!.content).toBe('新感想')
    expect(updated!.songs).toHaveLength(1)
    expect(updated!.updatedAt).toBeGreaterThanOrEqual(created.createdAt)
    // 清空图片后不残留空数组字段
    expect(updated!.images).toBeUndefined()
    expect(useDiaryStore.getState().posts).toHaveLength(1)
  })

  it('编辑不存在的 id 或非法输入返回 null', () => {
    expect(useDiaryStore.getState().updateDiaryPost('missing', validInput())).toBeNull()
    const created = useDiaryStore.getState().saveDiaryEntry(validInput())!
    expect(useDiaryStore.getState().updateDiaryPost(created.id, { title: '', content: '' })).toBeNull()
    expect(useDiaryStore.getState().posts[0].title).toBe('夜跑听歌')
  })

  it('向后兼容 publishPost 纯文字灵感帖', () => {
    useDiaryStore.getState().publishPost('  一段灵感  ', '开心')
    const post = useDiaryStore.getState().posts[0]
    expect(post.content).toBe('一段灵感')
    expect(post.mood).toBe('开心')
    expect(post.title).toBeUndefined()
    expect(post.images).toBeUndefined()
    expect(post.songs).toBeUndefined()
  })
})
