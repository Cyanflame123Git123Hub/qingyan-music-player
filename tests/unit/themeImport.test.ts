/**
 * themeImport 单元测试：导入主题数据净化（P1 修复——非法字段跳过、数值钳位）
 */

import { describe, expect, it } from 'vitest'
import { sanitizeImportedTheme } from '@renderer/theme/themeImport'

describe('sanitizeImportedTheme', () => {
  it('全合法数据：全部进入 patch，skipped 为空', () => {
    const { patch, skipped } = sanitizeImportedTheme({
      theme: 'light',
      themePreset: 'default',
      accentColor: '#ff8800',
      dynBgBlur: 40,
      dynBgBrightness: 0.55,
      dynBgTransitionMs: 800,
      dynBgEffect: 'clear',
      dynBgPulse: true,
    })
    expect(skipped).toEqual([])
    expect(patch.theme).toBe('light')
    expect(patch.themePreset).toBe('default')
    expect(patch.accentColor).toBe('#ff8800')
    expect(patch.dynBgBlur).toBe(40)
    expect(patch.dynBgBrightness).toBe(0.55)
    expect(patch.dynBgTransitionMs).toBe(800)
    expect(patch.dynBgEffect).toBe('clear')
    expect(patch.dynBgPulse).toBe(true)
  })

  it('非法 theme / themePreset / accentColor / effect 被跳过且不进 patch', () => {
    const { patch, skipped } = sanitizeImportedTheme({
      theme: 'blue',
      themePreset: 'not-exist',
      accentColor: 'red',
      dynBgEffect: 'laser',
    })
    expect(patch.theme).toBeUndefined()
    expect(patch.themePreset).toBeUndefined()
    expect(patch.accentColor).toBeUndefined()
    expect(patch.dynBgEffect).toBeUndefined()
    expect(skipped).toEqual(['theme', 'themePreset', 'accentColor', 'dynBgEffect'])
  })

  it('dynBg 数值越界钳位到边界（不跳过）', () => {
    const { patch, skipped } = sanitizeImportedTheme({
      dynBgBlur: 9999,
      dynBgBrightness: 5,
      dynBgTransitionMs: 50,
    })
    expect(skipped).toEqual([])
    expect(patch.dynBgBlur).toBe(60)
    expect(patch.dynBgBrightness).toBe(1.2)
    expect(patch.dynBgTransitionMs).toBe(400)
  })

  it('非数值 dynBg 字段被跳过', () => {
    const { patch, skipped } = sanitizeImportedTheme({
      dynBgBlur: 'heavy',
      dynBgBrightness: null,
      dynBgTransitionMs: NaN,
    })
    expect(patch.dynBgBlur).toBeUndefined()
    expect(patch.dynBgBrightness).toBeUndefined()
    expect(patch.dynBgTransitionMs).toBeUndefined()
    expect(skipped).toEqual(['dynBgBlur', 'dynBgBrightness', 'dynBgTransitionMs'])
  })

  it('空对象：无 patch 无 skipped（导入空配置不报错）', () => {
    const { patch, skipped } = sanitizeImportedTheme({})
    expect(patch).toEqual({})
    expect(skipped).toEqual([])
  })
})
