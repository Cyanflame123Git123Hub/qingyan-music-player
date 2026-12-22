import { describe, it, expect, afterEach } from 'vitest'
import { createStoreStorage, isMirrorPathname } from '@/utils/storeStorage'

afterEach(() => {
  localStorage.clear()
})

describe('storeStorage（镜像窗口只读持久化）', () => {
  it('按页面路径识别镜像窗口', () => {
    expect(isMirrorPathname('/')).toBe(false)
    expect(isMirrorPathname('/E:/app/dist/src/renderer/index.html')).toBe(false)
    expect(isMirrorPathname('/mini.html')).toBe(true)
    expect(isMirrorPathname('/E:/app/dist/src/renderer/mini.html')).toBe(true)
    expect(isMirrorPathname('/desktop-background.html')).toBe(true)
  })

  it('主窗口正常写入 localStorage', () => {
    const storage = createStoreStorage(false)
    expect(storage).toBeDefined()
    storage!.setItem('qingyan-test-main', { state: { a: 1 }, version: 0 })
    expect(localStorage.getItem('qingyan-test-main')).toContain('"a":1')
  })

  it('镜像窗口可读但写入被丢弃，不污染共享持久化', () => {
    const storage = createStoreStorage(true)
    storage!.setItem('qingyan-test-mini', { state: { b: 2 }, version: 0 })
    expect(localStorage.getItem('qingyan-test-mini')).toBeNull()

    localStorage.setItem('qingyan-test-seed', JSON.stringify({ state: { c: 3 }, version: 0 }))
    expect(storage!.getItem('qingyan-test-seed')).toEqual({ state: { c: 3 }, version: 0 })
    storage!.removeItem('qingyan-test-seed')
    expect(localStorage.getItem('qingyan-test-seed')).not.toBeNull()
  })
})
