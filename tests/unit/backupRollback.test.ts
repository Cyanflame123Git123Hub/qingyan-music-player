/**
 * 备份导入回滚（src/renderer/services/DataBackup.ts）
 *
 * 覆盖 A6 的「畸形备份完整拒绝且可回滚」：
 * - 回滚按「删新增 → 覆盖原值 → 重派生 → 删新增歌单 → 还原偏好 → 内存复位」执行；
 * - 某一步失败只记录错误，后续步骤继续（尽量把能还原的都还原）；
 * - 畸形备份在校验阶段就被拒绝，不会进入写入流程。
 */

import { describe, it, expect } from 'vitest'
import { importBackup, rollbackImport } from '@/services/DataBackup'
import type { Song } from '@/types/base'
import type { Playlist } from '@/types/playlist'

function makeSong(id: string): Song {
  return {
    id,
    path: `E:\\Music\\${id}.mp3`,
    title: id,
    artist: '歌手',
    album: '专辑',
    duration: 100,
    addedAt: 1,
    updatedAt: 1,
  }
}

function makePlaylist(id: string): Playlist {
  return { id, name: id, songIds: [], createdAt: 1, updatedAt: 1 }
}

type Snapshot = Parameters<typeof rollbackImport>[0]

/** 构造快照：导入前有 s1、歌单 keep，偏好仅有 settings 块 */
function makeSnapshot(): Snapshot {
  return {
    songs: [makeSong('s1')],
    playlists: [makePlaylist('keep')],
    storage: { 'qingyan-settings': { state: { theme: 'dark' } } },
    stores: {} as never,
  } as Snapshot
}

describe('rollbackImport', () => {
  it('删除本次新增、覆盖回快照原值、还原偏好与内存', async () => {
    const calls: string[] = []
    const failures = await rollbackImport(makeSnapshot(), {
      // 回滚时库里多了导入新增的 s-new
      getAllSongs: async () => [makeSong('s1'), makeSong('s-new')],
      removeSongs: async (ids) => {
        calls.push(`removeSongs:${ids.join(',')}`)
        return ids.length
      },
      restoreSongs: async (songs) => {
        calls.push(`restoreSongs:${songs.map((s) => s.id).join(',')}`)
      },
      syncTaxonomy: async () => {
        calls.push('syncTaxonomy')
      },
      getAllPlaylists: async () => [makePlaylist('keep'), makePlaylist('p-new')],
      deletePlaylist: async (id) => {
        calls.push(`deletePlaylist:${id}`)
      },
      writeStorage: (key) => {
        calls.push(`writeStorage:${key}`)
      },
      removeStorage: (key) => {
        calls.push(`removeStorage:${key}`)
      },
      reloadMemory: async () => {
        calls.push('reloadMemory')
      },
    })

    expect(failures).toEqual([])
    expect(calls).toEqual([
      'removeSongs:s-new',
      'restoreSongs:s1',
      'syncTaxonomy',
      'deletePlaylist:p-new',
      'writeStorage:qingyan-settings',
      // 快照里没有的偏好块要移除（导入新建的块不能留下）
      'removeStorage:qingyan-ui',
      'removeStorage:qingyan-audio',
      'removeStorage:qingyan-queue',
      'removeStorage:qingyan-diary',
      'reloadMemory',
    ])
  })

  it('曲库回滚失败时记录错误，歌单与偏好仍继续还原', async () => {
    const calls: string[] = []
    const failures = await rollbackImport(makeSnapshot(), {
      getAllSongs: async () => {
        throw new Error('db locked')
      },
      getAllPlaylists: async () => [makePlaylist('keep'), makePlaylist('p-new')],
      deletePlaylist: async (id) => {
        calls.push(`deletePlaylist:${id}`)
      },
      writeStorage: (key) => {
        calls.push(`writeStorage:${key}`)
      },
      removeStorage: () => {},
      reloadMemory: async () => {
        calls.push('reloadMemory')
      },
    })

    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain('曲库回滚失败')
    expect(failures[0]).toContain('db locked')
    // 曲库失败不阻断其余步骤
    expect(calls).toContain('deletePlaylist:p-new')
    expect(calls).toContain('reloadMemory')
  })

  it('回滚时库里没有新增歌曲则跳过删除（不产生无谓写操作）', async () => {
    const calls: string[] = []
    await rollbackImport(makeSnapshot(), {
      getAllSongs: async () => [makeSong('s1')],
      removeSongs: async (ids) => {
        calls.push(`removeSongs:${ids.length}`)
        return ids.length
      },
      restoreSongs: async () => {
        calls.push('restoreSongs')
      },
      syncTaxonomy: async () => {},
      getAllPlaylists: async () => [makePlaylist('keep')],
      deletePlaylist: async (id) => {
        calls.push(`deletePlaylist:${id}`)
      },
      writeStorage: () => {},
      removeStorage: () => {},
      reloadMemory: async () => {},
    })

    expect(calls).not.toContain('removeSongs:0')
    expect(calls).toContain('restoreSongs')
  })
})

describe('importBackup 对畸形备份整份拒绝', () => {
  it('字段非法时返回字段路径，且 marked 为未回滚（根本没有写入）', async () => {
    const result = await importBackup({
      format: 'qy-backup',
      version: 1,
      songs: [
        { id: 'ok', path: 'E:\\a.mp3', title: 't', artist: 'a', album: 'b', duration: 1, addedAt: 1, updatedAt: 1 },
        { id: 'bad', path: '', title: 't', artist: 'a', album: 'b', duration: 'x', addedAt: 1, updatedAt: 1 },
      ],
    })
    expect(result.ok).toBe(false)
    expect(result.rolledBack).toBe(false)
    expect(result.errors.some((e) => e.startsWith('songs[1].path'))).toBe(true)
    expect(result.errors.some((e) => e.startsWith('songs[1].duration'))).toBe(true)
    expect(result.stats.songsAdded).toBe(0)
  })

  it('空壳快照被拒绝（防止误导入清空曲库）', async () => {
    const result = await importBackup({ songs: [] })
    expect(result.ok).toBe(false)
    expect(result.rolledBack).toBe(false)
    expect(result.errors.join()).toContain('songs')
  })
})

describe('rollbackImport 取证记录回滚', () => {
  const makeReport = (id: string, songId = 's1') => ({
    id, songId, platform: '平台', sourceUrl: '', note: '', status: 'pending' as const,
    createdAt: 1, updatedAt: 1, version: 1,
  })

  it('删除本次导入新增的取证记录，并把同 id 记录覆盖回快照原值', async () => {
    const calls: string[] = []
    const snapshot = {
      ...makeSnapshot(),
      infringementReports: [makeReport('r1')],
    } as Snapshot
    const failures = await rollbackImport(snapshot, {
      getAllSongs: async () => [makeSong('s1')],
      removeSongs: async () => 0,
      restoreSongs: async () => {},
      syncTaxonomy: async () => {},
      getAllPlaylists: async () => [],
      deletePlaylist: async () => {},
      writeStorage: () => {},
      removeStorage: () => {},
      reloadMemory: async () => {},
      getAllInfringementReports: async () => [makeReport('r1', 's1'), makeReport('r-new', 's1')],
      removeInfringementReports: async (ids) => {
        calls.push(`removeReports:${ids.join(',')}`)
        return ids.length
      },
      restoreInfringementReports: async (reports) => {
        calls.push(`restoreReports:${reports.map((r) => r.id).join(',')}`)
      },
    })
    expect(failures).toEqual([])
    expect(calls).toEqual(['removeReports:r-new', 'restoreReports:r1'])
  })

  it('取证记录回滚失败只记录错误，不阻断其余步骤', async () => {
    const snapshot = {
      ...makeSnapshot(),
      infringementReports: [makeReport('r1')],
    } as Snapshot
    const failures = await rollbackImport(snapshot, {
      getAllSongs: async () => [makeSong('s1')],
      removeSongs: async () => 0,
      restoreSongs: async () => {},
      syncTaxonomy: async () => {},
      getAllPlaylists: async () => [],
      deletePlaylist: async () => {},
      writeStorage: () => {},
      removeStorage: () => {},
      reloadMemory: async () => {},
      getAllInfringementReports: async () => { throw new Error('db locked') },
      removeInfringementReports: async () => 0,
      restoreInfringementReports: async () => {},
    })
    expect(failures.some((f) => f.includes('取证记录回滚失败'))).toBe(true)
  })
})
