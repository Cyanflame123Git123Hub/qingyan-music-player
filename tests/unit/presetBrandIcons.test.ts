/**
 * 系统推荐品牌图标清单测试
 *
 * 验证：
 * - 默认推荐前 3 枚为双音符青焰图片预设（橙焰 / 青焰 / 流光），资源地址可解析到 PNG；
 * - 保留经典 emoji 预设且全部预设 id 唯一。
 */

import { describe, it, expect } from 'vitest'
import { PRESET_BRAND_ICONS } from '@/utils/presetBrandIcons'

describe('系统推荐品牌图标', () => {
  it('默认包含三枚双音符青焰图片预设', () => {
    const imagePresets = PRESET_BRAND_ICONS.filter((p) => p.imageUrl)
    expect(imagePresets.map((p) => p.id)).toEqual([
      'duo-flame-amber',
      'duo-flame-cyan',
      'duo-flame-ring',
    ])
    for (const p of imagePresets) {
      expect(p.label.length).toBeGreaterThan(0)
      expect(p.imageUrl).toMatch(/duo-flame-(amber|cyan|ring).*\.png/)
    }
  })

  it('保留经典 emoji 预设且 id 唯一', () => {
    expect(PRESET_BRAND_ICONS.filter((p) => p.emoji).length).toBeGreaterThanOrEqual(8)
    const ids = PRESET_BRAND_ICONS.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
