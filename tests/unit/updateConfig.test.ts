/**
 * 自动更新安全判定（src/main/update-config.ts）
 *
 * 守门点：
 * - 明文 http 更新源必须被拒绝（否则链路上任何人可替换 latest.yml / 安装包）；
 * - publisherName 缺失时必须产生告警（electron-updater 会静默跳过签名校验）；
 * - package.json 不得再把 verifyUpdateCodeSignature 关成 false。
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import {
  checkUpdateFeedUrl,
  publisherNameFromUpdateConfig,
  resolveUpdateSecurity,
} from '../../src/main/update-config'

const pkg = JSON.parse(
  readFileSync(resolve(process.cwd(), 'package.json'), 'utf8'),
) as { build: { win: Record<string, unknown> } }

describe('checkUpdateFeedUrl 更新源校验', () => {
  it('https 更新源通过', () => {
    expect(checkUpdateFeedUrl('https://dl.example.com/music/')).toEqual({
      ok: true,
      url: 'https://dl.example.com/music/',
    })
  })

  it('首尾空白被裁剪', () => {
    expect(checkUpdateFeedUrl('  https://dl.example.com/music  ')).toEqual({
      ok: true,
      url: 'https://dl.example.com/music',
    })
  })

  it('http 明文源被拒绝，并说明原因', () => {
    const result = checkUpdateFeedUrl('http://dl.example.com/music')
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toContain('https')
      expect(result.reason).toContain('http://')
    }
  })

  it('file / ftp 等非 https 协议同样被拒绝', () => {
    expect(checkUpdateFeedUrl('file:///E:/update').ok).toBe(false)
    expect(checkUpdateFeedUrl('ftp://dl.example.com/music').ok).toBe(false)
  })

  it('空值与非法 URL 被拒绝', () => {
    expect(checkUpdateFeedUrl(undefined).ok).toBe(false)
    expect(checkUpdateFeedUrl('   ').ok).toBe(false)
    expect(checkUpdateFeedUrl('dl.example.com/music').ok).toBe(false)
  })
})

describe('publisherNameFromUpdateConfig', () => {
  it('解析带引号与不带引号的 publisherName', () => {
    expect(publisherNameFromUpdateConfig('provider: generic\npublisherName: "CN=Qingyan Music"')).toBe(
      'CN=Qingyan Music',
    )
    expect(publisherNameFromUpdateConfig("publisherName: 'CN=Qingyan Music'")).toBe('CN=Qingyan Music')
    expect(publisherNameFromUpdateConfig('publisherName: Qingyan Music')).toBe('Qingyan Music')
  })

  it('缺失 / 空值 / 配置不存在都返回 null（即签名校验会被跳过）', () => {
    expect(publisherNameFromUpdateConfig('provider: generic\nurl: https://a/b')).toBeNull()
    expect(publisherNameFromUpdateConfig('publisherName: ""')).toBeNull()
    expect(publisherNameFromUpdateConfig('publisherName:')).toBeNull()
    expect(publisherNameFromUpdateConfig(null)).toBeNull()
  })
})

describe('resolveUpdateSecurity 汇总判定', () => {
  const signedYaml = 'provider: generic\nurl: https://dl.example.com/music\npublisherName: CN=Qingyan Music'

  it('https 源 + 有 publisherName：启用且无告警', () => {
    expect(
      resolveUpdateSecurity({ feedUrl: 'https://dl.example.com/music', updateConfigYaml: signedYaml }),
    ).toEqual({ enabled: true, feedUrl: 'https://dl.example.com/music', warnings: [] })
  })

  it('http 源：不启用，并给出拒绝原因', () => {
    const decision = resolveUpdateSecurity({
      feedUrl: 'http://dl.example.com/music',
      updateConfigYaml: signedYaml,
    })
    expect(decision.enabled).toBe(false)
    expect(decision.reason).toContain('https')
    expect(decision.warnings).toEqual([])
  })

  it('缺 publisherName：仍然启用，但必须告警签名校验未生效', () => {
    const decision = resolveUpdateSecurity({
      feedUrl: 'https://dl.example.com/music',
      updateConfigYaml: 'provider: generic\nurl: https://dl.example.com/music',
    })
    expect(decision.enabled).toBe(true)
    expect(decision.warnings).toHaveLength(1)
    expect(decision.warnings[0]).toContain('publisherName')
    expect(decision.warnings[0]).toContain('签名校验')
  })

  it('未配置更新源：不启用并说明原因', () => {
    const decision = resolveUpdateSecurity({ feedUrl: undefined, updateConfigYaml: null })
    expect(decision.enabled).toBe(false)
    expect(decision.reason).toContain('未配置更新源')
  })
})

describe('构建配置不再关闭更新签名校验', () => {
  it('package.json build.win 不包含 verifyUpdateCodeSignature: false', () => {
    expect(pkg.build.win.verifyUpdateCodeSignature).not.toBe(false)
  })
})
