/**
 * 歌曲编辑面板发行信息交互守护
 *
 * - 填写平台链接时本地自动识别平台名（不覆盖手填）
 * - 联网获取仅由手动按钮触发，结果需确认后分项应用（发行信息 / 封面 / 歌词）
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const panel = readFileSync(
  join(process.cwd(), 'src/renderer/components/views/SongDetailPanel.tsx'),
  'utf8',
)

describe('歌曲编辑面板发行信息', () => {
  it('填写平台链接走本地域名识别，且仅补空平台名', () => {
    expect(panel).toContain("import { applyPlatformUrl, parseReleaseDateTag }")
    expect(panel).toContain("field === 'url' ? applyPlatformUrl(p, value)")
    expect(panel).toContain('粘贴平台链接会自动识别平台名')
  })

  it('联网获取仅由手动按钮触发，结果需确认后分项应用', () => {
    expect(panel).toContain("'获取发行信息'")
    expect(panel).not.toContain("'从链接获取'")
    expect(panel).toContain('onClick={() => void handleFetchReleaseMetadata()}')
    expect(panel).toContain('应用发行信息')
    expect(panel).toContain('handleApplyReleaseSuggestion')
    expect(panel).toContain('role="status"')
    // 禁止在 useEffect 内自动联网
    expect(panel).not.toContain('useEffect(() => { void handleFetchReleaseMetadata')
    expect(panel).not.toContain('useEffect(() => { void window.electronAPI?.fetchReleaseMetadata')
  })

  it('封面与歌词经主进程落盘，且仅在用户点击分项按钮后应用', () => {
    expect(panel).toContain('window.electronAPI.downloadCoverArt(url, song.id)')
    expect(panel).toContain('window.electronAPI.addCoversToSong(song.id, [downloaded])')
    expect(panel).toContain('应用封面')
    expect(panel).toContain('releaseSuggestion.coverPreview')
    expect(panel).toContain('window.electronAPI.saveFetchedLyric(song.path, text)')
    expect(panel).toContain('invalidateLyricText(res.path)')
    expect(panel).toContain('保存歌词')
    expect(panel).toContain('Cover Art Archive')
    expect(panel).toContain('LRCLIB')
  })

  it('全量标签回填只补空的发行日期与发行公司', () => {
    expect(panel).toContain('if (releaseDate === undefined) {')
    expect(panel).toContain("parseReleaseDateTag(f.releaseDate ?? f['user:release_date'])")
    expect(panel).toContain('if (!releaseCompany && typeof f.publisher ===')
  })
})
