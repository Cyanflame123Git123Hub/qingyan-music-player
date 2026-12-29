/**
 * 发布资产纯逻辑单测（scripts/lib/release-assets.cjs）
 *
 * 覆盖：资产收集、三平台齐全与版本匹配校验、CHANGELOG 版本节抽取、Release 正文生成、remote 解析。
 */

import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import {
  collectAssets,
  checkAssetsReady,
  extractChangelogSection,
  buildReleaseNotes,
  parseRepoFromRemote,
} from '../../scripts/lib/release-assets.cjs'

const tempRoots: string[] = []

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

const CHANGELOG_TEXT = readFileSync(join(process.cwd(), 'CHANGELOG.md'), 'utf8')

describe('发布资产收集与校验', () => {
  it('按白名单递归收集非空资产并去重同名', () => {
    const root = mkdtempSync(join(tmpdir(), 'qy-publish-assets-'))
    tempRoots.push(root)
    mkdirSync(join(root, 'installer-win'), { recursive: true })
    mkdirSync(join(root, 'installer-mac'), { recursive: true })
    writeFileSync(join(root, 'installer-win', 'MusicPlayer-Setup-2.5.30.exe'), 'exe')
    writeFileSync(join(root, 'installer-win', 'MusicPlayer-Setup-2.5.30.exe.blockmap'), 'bm')
    writeFileSync(join(root, 'installer-win', 'latest.yml'), 'yml')
    writeFileSync(join(root, 'installer-mac', 'MusicPlayer-Setup-2.5.30.dmg'), 'dmg')
    writeFileSync(join(root, 'installer-mac', 'latest.yml'), 'dup')
    writeFileSync(join(root, 'installer-win', 'empty.txt'), '')
    writeFileSync(join(root, 'installer-win', 'ignore.zip'), 'zip')
    writeFileSync(join(root, 'installer-win', 'MusicPlayer-Setup-2.5.30.AppImage'), 'app')

    const assets = collectAssets(root)
    expect(assets.map((a) => a.name).sort()).toEqual([
      'MusicPlayer-Setup-2.5.30.AppImage',
      'MusicPlayer-Setup-2.5.30.dmg',
      'MusicPlayer-Setup-2.5.30.exe',
      'MusicPlayer-Setup-2.5.30.exe.blockmap',
      'latest.yml',
    ])
    expect(checkAssetsReady(assets.map((a) => a.name), '2.5.30').ok).toBe(true)
  })

  it('缺少任一平台安装包或版本不匹配时拒绝发布', () => {
    const base = [
      'MusicPlayer-Setup-2.5.30.exe',
      'MusicPlayer-Setup-2.5.30.dmg',
      'MusicPlayer-Setup-2.5.30.AppImage',
    ]
    expect(checkAssetsReady(base, '2.5.30').ok).toBe(true)
    expect(checkAssetsReady(base.slice(0, 2), '2.5.30').missing).toEqual(['.AppImage'])
    // .blockmap 不能冒充安装包
    expect(
      checkAssetsReady(['MusicPlayer-Setup-2.5.30.exe.blockmap', base[1], base[2]], '2.5.30')
        .ok,
    ).toBe(false)
    // 混入旧版本包时拒绝，防止误发
    const stale = ['MusicPlayer-Setup-2.5.29.exe', base[1], base[2]]
    expect(checkAssetsReady(stale, '2.5.30').mismatched.length).toBe(1)
  })
})

describe('Release 正文生成', () => {
  it('优先抽取当前版本节并列出真实产物文件名', () => {
    const notes = buildReleaseNotes({
      tag: 'v2.5.30',
      version: '2.5.30',
      assetNames: [
        'MusicPlayer-Setup-2.5.30.exe',
        'MusicPlayer-Setup-2.5.30.dmg',
        'MusicPlayer-Setup-2.5.30.AppImage',
        'latest.yml',
      ],
      changelog: CHANGELOG_TEXT,
      builtAt: '2026-12-29T00:00:00Z',
    })
    expect(notes).toContain('## v2.5.30')
    expect(notes).toContain('- `MusicPlayer-Setup-2.5.30.exe`')
    expect(notes).toContain('- `MusicPlayer-Setup-2.5.30.dmg`')
    expect(notes).toContain('- `MusicPlayer-Setup-2.5.30.AppImage`')
    expect(notes).not.toContain('qingyan-music-player-setup-')
    expect(notes).not.toContain('latest.yml')
    expect(notes).toContain('## [2.5.30] - 2026-12-29')
    expect(notes).not.toContain('## [2.5.28]')
  })

  it('版本节缺失时回退 Unreleased', () => {
    // 仓库 CHANGELOG 存在 [Unreleased] 段时回退到该段，且绝不复用已发布版本的内容
    const missingVersion = '9.9.9'
    const fallback = extractChangelogSection(CHANGELOG_TEXT, missingVersion)
    expect(fallback.startsWith('## [Unreleased]')).toBe(true)
    expect(fallback).not.toContain('## [2.5.31]')
    expect(
      extractChangelogSection(
        '## [Unreleased]\n\n### Added\n- 新功能\n\n---\n\n## [2.5.28]\n- 旧',
        missingVersion,
      ),
    ).toContain('- 新功能')
  })
})

describe('仓库地址解析', () => {
  it('支持 https / ssh / .git 后缀', () => {
    expect(parseRepoFromRemote('https://github.com/Cyanflame123Git123Hub/qingyan-music-player.git')).toBe(
      'Cyanflame123Git123Hub/qingyan-music-player',
    )
    expect(parseRepoFromRemote('git@github.com:Cyanflame123Git123Hub/qingyan-music-player.git')).toBe(
      'Cyanflame123Git123Hub/qingyan-music-player',
    )
    expect(parseRepoFromRemote('bad-url')).toBeNull()
  })
})
