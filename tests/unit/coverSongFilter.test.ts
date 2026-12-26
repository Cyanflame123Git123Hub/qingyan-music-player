/**
 * 封面图库「按歌曲筛选」候选下拉与管理态守护（§9.13）
 *
 * 判别力：
 * - 模糊匹配歌名/歌手/片段、无歌手歌曲、重名同歌手按 song.id 区分、候选上限 30
 * - 输入中绝不改 songFilter（防退回图库），选中候选直传 song.id（防字符串反查）
 * - 单歌曲管理模式隐藏图库搜索与三态筛选器，避免全库计数口径分叉
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import type { Song } from '@/types'
import { filterSongCandidates, SONG_FILTER_CANDIDATE_LIMIT } from '@/utils/songFilterCandidates'

function song(id: string, title: string, artist = ''): Song {
  return { id, title, artist, path: `E:/music/${id}.mp3` } as Song
}

const SONGS: Song[] = [
  song('s1', '夜空中最亮的星', '逃跑计划'),
  song('s2', '晴天', '周杰伦'),
  song('s3', '晴天', '周杰伦'), // 同名同歌手，按 song.id 区分
  song('s4', '无歌手单曲'),
]

describe('filterSongCandidates', () => {
  it('空查询返回空；上限为 30', () => {
    expect(filterSongCandidates(SONGS, '')).toEqual([])
    expect(filterSongCandidates(SONGS, '   ')).toEqual([])
    expect(SONG_FILTER_CANDIDATE_LIMIT).toBe(30)
  })

  it('支持歌名、歌手、片段模糊匹配与大小写不敏感', () => {
    expect(filterSongCandidates(SONGS, '夜空').map((s) => s.id)).toEqual(['s1'])
    expect(filterSongCandidates(SONGS, '逃跑').map((s) => s.id)).toEqual(['s1'])
    expect(filterSongCandidates(SONGS, '晴天 周杰伦').map((s) => s.id)).toEqual(['s2', 's3'])
    expect(filterSongCandidates(SONGS, '  晴天   周杰伦 ').map((s) => s.id)).toEqual(['s2', 's3'])
    expect(filterSongCandidates(SONGS, '晴天 不存在')).toEqual([])
    expect(filterSongCandidates(SONGS, 'ZHOU')).toEqual([])
  })

  it('无歌手歌曲可命中，不依赖尾随空格拼接标签', () => {
    expect(filterSongCandidates(SONGS, '无歌手').map((s) => s.id)).toEqual(['s4'])
  })

  it('同名同歌手多首歌保留全部候选，按 song.id 区分', () => {
    const found = filterSongCandidates(SONGS, '晴天')
    expect(found.map((s) => s.id)).toEqual(['s2', 's3'])
    expect(new Set(found.map((s) => s.id)).size).toBe(2)
  })

  it('限制最多返回 30 条', () => {
    const many = Array.from({ length: 50 }, (_, i) => song(`m${i}`, `同一首 ${i}`, '歌手'))
    expect(filterSongCandidates(many, '同一首')).toHaveLength(30)
  })
})

describe('ManageGalleryPanel 按歌曲筛选结构守护', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/renderer/components/cover-gallery/ManageGalleryPanel.tsx'), 'utf-8')

  it('输入中只更新文本与候选，绝不清空或改动 songFilter', () => {
    const start = src.indexOf('const handleSongFilterInput =')
    const body = src.slice(start, src.indexOf('\n  }', start))
    expect(body).toContain('setSongFilterLabel(raw)')
    expect(body).toContain('setSongDropdownOpen(true)')
    expect(body).not.toContain('setSongFilter(')
  })

  it('选中候选直传 song.id，候选下拉支持键盘与点外部关闭', () => {
    expect(src).toContain('setSongFilter(song.id)')
    expect(src).toContain('role="listbox"')
    expect(src).toContain('aria-autocomplete="list"')
    expect(src).toContain('handleSongFilterKeyDown')
    expect(src).toContain("document.addEventListener('mousedown'")
    expect(src).not.toContain('songs.find((s) => `${s.title} - ${s.artist}`.toLowerCase() === q)')
  })

  it('单歌曲管理模式下隐藏图库搜索与三态筛选器，避免计数脱节', () => {
    expect(src.match(/\{!songFilter && \(/g)?.length ?? 0).toBeGreaterThanOrEqual(3)
    expect(src).not.toMatch(/setTimeout\(\(\) => \{\s*if \(songFilter\)/)
  })
})
