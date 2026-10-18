/**
 * PluginManager 单元测试
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { PluginManager } from '@/plugins/PluginManager'
import { BasePlugin } from '@/plugins/PluginBase'

const STORAGE_KEY = 'plugin_manager_state'

class MockPlugin extends BasePlugin {
  constructor(id: string) {
    super({ id, name: id, version: '1.0.0', description: 'mock', author: 'test' })
  }
  async onLoad() {}
  async onEnable() {}
  async onDisable() {}
  async onUninstall() {}
  async onDestroy() {}
}

describe('PluginManager', () => {
  let pm: PluginManager

  beforeEach(() => {
    // 清除持久化白名单，避免测试间互相污染
    localStorage.removeItem(STORAGE_KEY)
    PluginManager['reset']()
    pm = PluginManager.getInstance()
  })

  it('should register a plugin', () => {
    const plugin = new MockPlugin('test-plugin')
    const result = pm.register(plugin)
    expect(result.ok).toBe(true)
    expect(pm.has('test-plugin')).toBe(true)
  })

  it('should reject duplicate registration', () => {
    const plugin = new MockPlugin('dup')
    pm.register(plugin)
    const result = pm.register(plugin)
    expect(result.ok).toBe(false)
  })

  it('should load and enable a plugin', async () => {
    const plugin = new MockPlugin('loader')
    pm.register(plugin)
    const loadResult = await pm.load('loader')
    expect(loadResult.ok).toBe(true)
    expect(pm.isEnabled('loader')).toBe(false)

    const enableResult = await pm.enable('loader')
    expect(enableResult.ok).toBe(true)
    expect(pm.isEnabled('loader')).toBe(true)
  })

  it('should disable a plugin', async () => {
    const plugin = new MockPlugin('disabler')
    pm.register(plugin)
    await pm.enable('disabler')
    await pm.disable('disabler')
    expect(pm.isEnabled('disabler')).toBe(false)
  })

  it('should uninstall a plugin', async () => {
    const plugin = new MockPlugin('uninstaller')
    pm.register(plugin)
    await pm.enable('uninstaller')
    await pm.uninstall('uninstaller')
    expect(pm.has('uninstaller')).toBe(false)
  })

  it('should handle plugin errors gracefully', async () => {
    const brokenPlugin = new (class extends BasePlugin {
      constructor() {
        super({ id: 'broken', name: 'Broken', version: '1.0.0', description: 'broken', author: 'test' })
      }
      async onEnable() { throw new Error('Intentional failure') }
    })()
    pm.register(brokenPlugin)
    const result = await pm.enable('broken')
    expect(result.ok).toBe(false)
  })

  it('should provide health report', () => {
    pm.register(new MockPlugin('healthy'))
    const health = pm.getHealth()
    expect(health.total).toBe(1)
    expect(health.enabled).toBe(0)
  })

  // ============ L-8：setEnabled / restoreEnabled ============

  it('setEnabled(false) disables a previously enabled plugin', async () => {
    pm.register(new MockPlugin('toggle-a'))
    await pm.setEnabled('toggle-a', true)
    expect(pm.isEnabled('toggle-a')).toBe(true)

    await pm.setEnabled('toggle-a', false)
    expect(pm.isEnabled('toggle-a')).toBe(false)
  })

  it('setEnabled(true) enables a previously disabled plugin', async () => {
    pm.register(new MockPlugin('toggle-b'))
    await pm.setEnabled('toggle-b', true)
    await pm.setEnabled('toggle-b', false)
    expect(pm.isEnabled('toggle-b')).toBe(false)

    await pm.setEnabled('toggle-b', true)
    expect(pm.isEnabled('toggle-b')).toBe(true)
  })

  it('setEnabled on unregistered plugin returns ok: false', async () => {
    const result = await pm.setEnabled('ghost', true)
    expect(result.ok).toBe(false)
  })

  it('restoreEnabled enables only previously-enabled plugins, not all', async () => {
    pm.register(new MockPlugin('alpha'))
    pm.register(new MockPlugin('beta'))

    // 启动时用户只启用了 alpha，持久化白名单只有 alpha
    await pm.setEnabled('alpha', true)
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      enabledPlugins: ['alpha'],
      timestamp: Date.now(),
    }))

    // 模拟重启：重置 pm，让新实例 _loadState 读到白名单
    PluginManager['reset']()
    pm = PluginManager.getInstance()
    // 重新注册（模拟 registerBuiltinPlugins）
    pm.register(new MockPlugin('alpha'))
    pm.register(new MockPlugin('beta'))

    await pm.restoreEnabled()
    expect(pm.isEnabled('alpha')).toBe(true)
    expect(pm.isEnabled('beta')).toBe(false)
  })

  it('restoreEnabled is no-op when nothing was previously enabled', async () => {
    pm.register(new MockPlugin('lonely'))
    await pm.restoreEnabled()
    expect(pm.isEnabled('lonely')).toBe(false)
  })

  it('restoreEnabled cleans up unregistered ids in the whitelist', async () => {
    pm.register(new MockPlugin('alive'))
    // 模拟白名单里残留了一个已卸载的插件 id
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      enabledPlugins: ['alive', 'uninstalled-ghost'],
      timestamp: Date.now(),
    }))
    PluginManager['reset']()
    pm = PluginManager.getInstance()
    pm.register(new MockPlugin('alive'))

    await pm.restoreEnabled()
    expect(pm.isEnabled('alive')).toBe(true)
    // 白名单里不应再包含 ghost
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY)!)
    expect(raw.enabledPlugins).not.toContain('uninstalled-ghost')
  })
})
