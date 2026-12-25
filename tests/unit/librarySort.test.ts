/**
 * R9 音乐库排序单测（P1-1 回归）
 *
 * 覆盖标题降序真实反转、数值列升降序、缺值沉底与脏偏好回落。
 */

import { describe, it, expect } from 'vitest'
import type { Song } from '@/types'
import { applyLibrarySort, librarySortComparator, normalizeLibrarySort } from '@/utils/librarySort'

function song(title: string, extra: Partial<Song> = {}): Song {
  return {
    id: title,
    path: `E:/Music/${title}.mp3`,
    title,
    artist: 'Artist',
    album: 'Album',
    duration: 0,
    addedAt: 0,
    updatedAt: 0,
    ...extra,
  }
}

describe('normalizeLibrarySort', () => {
  it('缺字段 / 非法键 / 非法方向回落合法偏好', () => {
    expect(normalizeLibrarySort(undefined)).toEqual({ key: 'title', dir: 'asc' })
    expect(normalizeLibrarySort({ key: 'evil', dir: 'sideways' })).toEqual({ key: 'title', dir: 'asc' })
    expect(normalizeLibrarySort({ key: 'duration' })).toEqual({ key: 'duration', dir: 'desc' })
    expect(normalizeLibrarySort({ key: 'title', dir: 'desc' })).toEqual({ key: 'title', dir: 'desc' })
  })
})

describe('applyLibrarySort', () => {
  const input = [
    song('B', { duration: 200, addedAt: 100 }),
    song('A', { duration: 100, addedAt: 300 }),
    song('C', { duration: 0, addedAt: 0 }),
  ]

  it('标题升序复用增量缓存原数组，降序真正反转', () => {
    expect(applyLibrarySort(input, { key: 'title', dir: 'asc' })).toBe(input)
    expect(applyLibrarySort(input, { key: 'title', dir: 'desc' }).map((s) => s.title)).toEqual(['C', 'A', 'B'])
    // 不改动输入数组
    expect(input.map((s) => s.title)).toEqual(['B', 'A', 'C'])
  })

  it('时长降序 / 升序均把缺值排末尾', () => {
    expect(applyLibrarySort(input, { key: 'duration', dir: 'desc' }).map((s) => s.title)).toEqual(['B', 'A', 'C'])
    expect(applyLibrarySort(input, { key: 'duration', dir: 'asc' }).map((s) => s.title)).toEqual(['A', 'B', 'C'])
  })

  it('加入时间升序 / 降序与缺值沉底', () => {
    expect(applyLibrarySort(input, { key: 'addedAt', dir: 'asc' }).map((s) => s.title)).toEqual(['B', 'A', 'C'])
    expect(applyLibrarySort(input, { key: 'addedAt', dir: 'desc' }).map((s) => s.title)).toEqual(['A', 'B', 'C'])
  })

  it('title 维度不生成比较器（由调用方复用增量缓存）', () => {
    expect(librarySortComparator({ key: 'title', dir: 'asc' })).toBeNull()
    expect(librarySortComparator({ key: 'title', dir: 'desc' })).toBeNull()
  })
})
