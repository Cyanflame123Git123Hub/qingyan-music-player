/**
 * 自动更新错误文案本地化
 *
 * 守门点：常见英文错误映射为中文原因；未命中保留原文；超长截断；空值给「未知错误」。
 */
import { describe, it, expect } from 'vitest'
import { formatAutoUpdateError } from '@/utils/autoUpdateError'

describe('formatAutoUpdateError', () => {
  it('常见错误映射为中文', () => {
    expect(formatAutoUpdateError('net::ERR_INTERNET_DISCONNECTED')).toContain('网络连接失败')
    expect(formatAutoUpdateError('getaddrinfo ENOTFOUND dl.example.com')).toContain('网络连接失败')
    expect(formatAutoUpdateError('HttpError: 404 Not Found')).toContain('404')
    expect(formatAutoUpdateError('HttpError: 403 Forbidden')).toContain('403')
    expect(formatAutoUpdateError('Sha512 checksum mismatch')).toContain('校验失败')
    expect(formatAutoUpdateError('The publisher name is not valid')).toContain('签名校验失败')
    expect(formatAutoUpdateError('Error: ENOSPC: no space left on device')).toContain('磁盘空间不足')
  })

  it('未命中保留原文；空值返回未知错误；超长截断', () => {
    expect(formatAutoUpdateError('installer missing')).toBe('installer missing')
    expect(formatAutoUpdateError('')).toBe('未知错误')
    expect(formatAutoUpdateError(null)).toBe('未知错误')
    const long = 'x'.repeat(200)
    const out = formatAutoUpdateError(long)
    expect(out.length).toBeLessThan(long.length)
    expect(out.endsWith('…')).toBe(true)
  })
})
