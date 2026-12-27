/**
 * 备份字段级 schema（src/renderer/services/backupSchema.ts）
 *
 * 守门点：畸形备份必须「整份拒绝」并给出字段路径，而不是把坏记录写进曲库。
 */

import { describe, it, expect } from 'vitest'
import { validateBackupPayload } from '@/services/backupSchema'

/** 构造一首字段齐全的合法歌曲 */
function song(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 's1',
    path: 'E:\\Music\\a.mp3',
    title: '标题',
    artist: '歌手',
    album: '专辑',
    duration: 200,
    addedAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  }
}

function fullBackup(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { format: 'qy-backup', version: 1, songs: [song()], playlists: [], storage: {}, ...overrides }
}

describe('validateBackupPayload 合法输入', () => {
  it('完整备份通过，并原样保留歌曲字段', () => {
    const result = validateBackupPayload(fullBackup())
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.backup.source).toBe('full')
    expect(result.backup.songs).toHaveLength(1)
    expect(result.backup.songs[0]).toMatchObject({ id: 's1', title: '标题', duration: 200 })
  })

  it('D7 曲库快照（无 format、只有 songs）也接受', () => {
    const result = validateBackupPayload({ songs: [song()] })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.backup.source).toBe('snapshot')
    expect(result.backup.playlists).toEqual([])
    expect(result.backup.storage).toEqual({})
  })

  it('规范化：未知字段被丢弃（不把第三方数据带进持久层）', () => {
    const result = validateBackupPayload(fullBackup({ songs: [song({ hacker: 'x', __proto__x: 1 })] }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.backup.songs[0]).not.toHaveProperty('hacker')
    expect(result.backup.songs[0]).not.toHaveProperty('__proto__x')
  })

  it('可选字段类型正确时保留（year / genre / fileMtime）', () => {
    const result = validateBackupPayload(
      fullBackup({ songs: [song({ year: 2020, genre: '民谣', fileMtime: 123.5 })] }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.backup.songs[0]).toMatchObject({ year: 2020, genre: '民谣', fileMtime: 123.5 })
  })

  it('歌单与偏好块在字段合规时保留', () => {
    const result = validateBackupPayload(
      fullBackup({
        playlists: [{ id: 'p1', name: '喜欢', songIds: ['s1'], createdAt: 1, updatedAt: 2 }],
        storage: { 'qingyan-settings': { state: { theme: 'dark' }, version: 3 } },
      }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.backup.playlists).toHaveLength(1)
    expect(result.backup.storage['qingyan-settings']).toEqual({ state: { theme: 'dark' }, version: 3 })
  })
})

describe('validateBackupPayload 畸形输入整份拒绝', () => {
  it('非对象直接拒绝', () => {
    for (const bad of [null, 42, 'x', [1, 2]]) {
      const result = validateBackupPayload(bad)
      expect(result.ok).toBe(false)
    }
  })

  it('空壳快照（无 format 且无歌曲）被拒绝', () => {
    const result = validateBackupPayload({ songs: [] })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues[0].path).toBe('songs')
  })

  it('format 魔数错误 / version 非数字被拒绝', () => {
    const wrongFormat = validateBackupPayload({ ...fullBackup(), format: 'other-app' })
    expect(wrongFormat.ok).toBe(false)
    const wrongVersion = validateBackupPayload({ ...fullBackup(), version: '1' })
    expect(wrongVersion.ok).toBe(false)
    if (wrongVersion.ok) return
    expect(wrongVersion.issues.map((i) => i.path)).toContain('version')
  })

  it('歌曲缺 id 时报告具体字段路径 songs[0].id', () => {
    const result = validateBackupPayload(fullBackup({ songs: [song({ id: '' })] }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues).toEqual([{ path: 'songs[0].id', message: '缺少歌曲 id' }])
  })

  it('第 3 首 duration 是字符串时，问题定位到 songs[2].duration', () => {
    const result = validateBackupPayload(
      fullBackup({ songs: [song({ id: 'a' }), song({ id: 'b' }), song({ id: 'c', duration: '200' })] }),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues.map((i) => i.path)).toContain('songs[2].duration')
  })

  it('可选字段类型错误同样拒绝（year 为字符串）', () => {
    const result = validateBackupPayload(fullBackup({ songs: [song({ year: '2020' })] }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues.map((i) => i.path)).toContain('songs[0].year')
  })

  it('歌单 songIds 含非字符串时拒绝', () => {
    const result = validateBackupPayload(
      fullBackup({ playlists: [{ id: 'p1', name: 'p', songIds: [1], createdAt: 1, updatedAt: 2 }] }),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues.map((i) => i.path)).toContain('playlists[0].songIds')
  })

  it('storage 块缺 state 对象时拒绝并点名键名', () => {
    const result = validateBackupPayload(fullBackup({ storage: { 'qingyan-settings': { theme: 'dark' } } }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues.map((i) => i.path)).toContain('storage.qingyan-settings.state')
  })

  it('问题过多时截断提示，但依然整份拒绝', () => {
    const songs = Array.from({ length: 60 }, (_, i) => song({ id: `x${i}`, duration: 'bad' }))
    const result = validateBackupPayload(fullBackup({ songs }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    // 20 条字段问题 + 1 条「另有 N 处问题未列出」
    expect(result.issues.length).toBe(21)
    expect(result.issues[result.issues.length - 1].message).toContain('未列出')
  })
})

describe('validateBackupPayload 智能歌单规则白名单', () => {
  const basePlaylist = { id: 'p1', name: '智能', songIds: [], createdAt: 1, updatedAt: 2 }

  it('合法规则保留规范化字段并丢弃未知字段', () => {
    const result = validateBackupPayload(
      fullBackup({
        playlists: [{
          ...basePlaylist,
          rule: {
            filter: { genre: ' pop ', minYear: 2000, unknown: 'x' },
            sort: 'title',
            limit: 5,
            extra: 'drop-me',
          },
        }],
      }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.backup.playlists[0].rule).toEqual({
      filter: { genre: 'pop', minYear: 2000 },
      sort: 'title',
      limit: 5,
    })
  })

  it('非法规则（年份区间倒置 / 上限为负）整份拒绝并定位 playlists[0].rule', () => {
    const badRange = validateBackupPayload(
      fullBackup({
        playlists: [{ ...basePlaylist, rule: { filter: { minYear: 2024, maxYear: 2000 } } }],
      }),
    )
    expect(badRange.ok).toBe(false)
    if (badRange.ok) return
    expect(badRange.issues.map((i) => i.path)).toContain('playlists[0].rule')

    const badLimit = validateBackupPayload(
      fullBackup({
        playlists: [{ ...basePlaylist, rule: { filter: {}, limit: -3 } }],
      }),
    )
    expect(badLimit.ok).toBe(false)
    if (badLimit.ok) return
    expect(badLimit.issues.map((i) => i.path)).toContain('playlists[0].rule')
  })

  it('rule 非对象（字符串）整份拒绝', () => {
    const result = validateBackupPayload(
      fullBackup({ playlists: [{ ...basePlaylist, rule: 'pop' }] }),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues.map((i) => i.path)).toContain('playlists[0].rule')
  })
})

describe('validateBackupPayload 结构化数组（版权记录 / 签约合同 / 发行平台）', () => {
  const validCopyright = {
    id: 'cert_1', organization: '音著协', evidenceType: 'certificate',
    evidencePath: '/data/attachments/s1/cert.pdf', createdAt: 1_700_000_000_000,
  }
  const validContract = {
    id: 'cert_2', platform: '网易云', startDate: 1_700_000_000_000,
    endDate: 1_800_000_000_000, autoRenew: true, createdAt: 1_700_000_000_000,
  }

  it('合法版权记录 / 签约合同保留并规范化', () => {
    const result = validateBackupPayload(
      fullBackup({ songs: [song({ copyrightRecords: [validCopyright], licensingContracts: [validContract] })] }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.backup.songs[0].copyrightRecords).toEqual([validCopyright])
    expect(result.backup.songs[0].licensingContracts).toEqual([validContract])
  })

  it('数组字段为 null 视为未填（不静默拒绝整首歌）', () => {
    const result = validateBackupPayload(
      fullBackup({ songs: [song({ copyrightRecords: null, licensingContracts: null, releasePlatforms: null })] }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.backup.songs[0].copyrightRecords).toBeUndefined()
    expect(result.backup.songs[0].licensingContracts).toBeUndefined()
    expect(result.backup.songs[0].releasePlatforms).toBeUndefined()
  })

  it('可选字段类型错误（registrationNo 为数字）整份拒绝并定位到字段路径', () => {
    const result = validateBackupPayload(
      fullBackup({ songs: [song({ copyrightRecords: [{ ...validCopyright, registrationNo: 123 }] })] }),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues.map((i) => i.path)).toContain('songs[0].copyrightRecords[0].registrationNo')
  })

  it('签约合同缺少必填 platform 时整份拒绝', () => {
    const result = validateBackupPayload(
      fullBackup({ songs: [song({ licensingContracts: [{ ...validContract, platform: '' }] })] }),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues.map((i) => i.path)).toContain('songs[0].licensingContracts[0].platform')
  })
})

describe('validateBackupPayload 侵权取证记录（顶层数组）', () => {
  const validReport = {
    id: 'inf_1',
    songId: 's1',
    platform: '某短视频平台',
    sourceUrl: 'https://example.com/v/1',
    note: '未授权搬运',
    attachmentPath: '/data/attachments/s1/infringement/a.png',
    status: 'pending',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_500,
    version: 1,
  }

  it('合法取证记录保留（含可选 attachmentPath）', () => {
    const result = validateBackupPayload(fullBackup({ infringementReports: [validReport] }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.backup.infringementReports).toEqual([validReport])
  })

  it('旧版备份缺少 infringementReports 字段 → 视为空数组（兼容）', () => {
    const result = validateBackupPayload(fullBackup())
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.backup.infringementReports).toEqual([])
  })

  it('非数组整份拒绝并定位到 infringementReports', () => {
    const result = validateBackupPayload(fullBackup({ infringementReports: 'oops' }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues.map((i) => i.path)).toContain('infringementReports')
  })

  it('非法状态 / 缺少 songId 整份拒绝并定位到具体字段', () => {
    const badStatus = validateBackupPayload(
      fullBackup({ infringementReports: [{ ...validReport, status: 'done' }] }),
    )
    expect(badStatus.ok).toBe(false)
    if (badStatus.ok) return
    expect(badStatus.issues.map((i) => i.path)).toContain('infringementReports[0].status')

    const missingSong = validateBackupPayload(
      fullBackup({ infringementReports: [{ ...validReport, songId: '' }] }),
    )
    expect(missingSong.ok).toBe(false)
    if (missingSong.ok) return
    expect(missingSong.issues.map((i) => i.path)).toContain('infringementReports[0].songId')
  })

  it('可选字段类型错误（attachmentPath 为数字）整份拒绝', () => {
    const result = validateBackupPayload(
      fullBackup({ infringementReports: [{ ...validReport, attachmentPath: 123 }] }),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues.map((i) => i.path)).toContain('infringementReports[0].attachmentPath')
  })
})
