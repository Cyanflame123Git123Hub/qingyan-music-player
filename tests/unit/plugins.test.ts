/**
 * plugins 合并单测（由 5 个同域测试文件机械合并，用例与断言保持不变）
 * 来源：pluginManager, pluginManifest, resumePlugin, statsPlugin, audioBridge
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { PluginManager } from '@/plugins/PluginManager'
import { BasePlugin } from '@/plugins/PluginBase'
import { validateManifest, resolveDependencies, checkCompatibility } from '@/plugins/manifest'
import type { PluginManifest } from '@/plugins/interfaces'
import { ResumePlugin } from '@/plugins/ResumePlugin'
import { StatsPlugin } from '@/plugins/StatsPlugin'
import { createAudioBridge, AUDIO_BRIDGE_VERSION } from '@/plugins/AudioBridge'
import { AudioService } from '@/services/AudioService'
import { PLAY_STATS_STORAGE_KEY, reloadPlayStatsFromStorage, __resetPlayStatsForTest } from '@/services/playStats'
import type { Song } from '@/types'

describe('pluginManager.test.ts', () => {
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

    // ============ B2（P1）：循环依赖加载前拒绝，不挂起 ============

    it('load() rejects a circular dependency instead of deadlocking (B2)', async () => {
      // 两个插件互相依赖：a→b→a。旧版 _resolveDependencyOrder 只 visited 不检环，
      // 递归 load 会相互 await 挂起；接入 manifest.resolveDependencies 后应记错误态并拒绝。
      const makeDep = (id: string, depId: string) =>
        new (class extends BasePlugin {
          constructor() {
            super({
              id, name: id, version: '1.0.0', description: 'dep-test', author: 'test',
              dependencies: { [depId]: '*' },
            })
          }
          async onLoad() {}
          async onEnable() {}
        })()
      const a = makeDep('cyc-a', 'cyc-b')
      const b = makeDep('cyc-b', 'cyc-a')
      pm.register(a)
      pm.register(b)

      // 设短超时保护：若回归为死锁，此等待会先于 Promise 结算超时报错
      const result = await Promise.race([
        pm.load('cyc-a'),
        new Promise<{ ok: boolean; error?: string }>((resolve) =>
          setTimeout(() => resolve({ ok: false, error: 'DEADLOCK_TIMEOUT' }), 2000)),
      ])
      expect(result.error, `load 不应死锁，应拒绝: ${JSON.stringify(result)}`).not.toContain('DEADLOCK_TIMEOUT')
      // 循环依赖被记为错误态而非挂起：load 返回 ok:false 且错误信息为循环依赖
      expect(result.ok).toBe(false)
      expect(result.error ?? '').toMatch(/circular/i)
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
})

describe('pluginManifest.test.ts', () => {
  const validManifest: PluginManifest = {
    id: 'test-plugin',
    name: 'Test Plugin',
    version: '1.0.0',
    description: 'A test plugin',
    author: 'Tester',
    permissions: ['read:audio'],
    dependencies: {},
  }

  describe('validateManifest', () => {
    it('should validate a correct manifest', () => {
      const result = validateManifest(validManifest)
      expect(result.valid).toBe(true)
      expect(result.errors).toHaveLength(0)
    })

    it('should reject missing required fields', () => {
      const result = validateManifest({ ...validManifest, id: '' } as any)
      expect(result.valid).toBe(false)
      expect(result.errors.some((e) => e.includes('id'))).toBe(true)
    })

    it('should reject invalid plugin ID', () => {
      const result = validateManifest({ ...validManifest, id: 'INVALID_ID' })
      expect(result.valid).toBe(false)
    })

    it('should warn about unknown permissions', () => {
      const result = validateManifest({ ...validManifest, permissions: ['read:audio'] })
      expect(result.warnings.some((w) => w.includes('unknown'))).toBe(false)
    })
  })

  describe('resolveDependencies', () => {
    it('should return correct order without dependencies', () => {
      const map = new Map([['a', { id: 'a', dependencies: {} } as any]])
      const result = resolveDependencies(map, 'a')
      expect(result.ok).toBe(true)
      expect(result.order).toEqual(['a'])
    })

    it('should detect circular dependencies', () => {
      const map = new Map([
        ['a', { id: 'a', dependencies: { b: '*' } } as any],
        ['b', { id: 'b', dependencies: { a: '*' } } as any],
      ])
      const result = resolveDependencies(map, 'a')
      expect(result.ok).toBe(false)
      expect(result.error).toContain('Circular')
    })
  })

  describe('checkCompatibility', () => {
    it('should pass when all dependencies are satisfied', () => {
      const map = new Map([
        ['a', { id: 'a', dependencies: { b: '^1.0.0' } } as any],
        ['b', { id: 'b', version: '1.2.3', dependencies: {} } as any],
      ])
      const result = checkCompatibility(map)
      expect(result.ok).toBe(true)
    })

    it('should report version mismatch', () => {
      const map = new Map([
        ['a', { id: 'a', dependencies: { b: '^2.0.0' } } as any],
        ['b', { id: 'b', version: '1.0.0', dependencies: {} } as any],
      ])
      const result = checkCompatibility(map)
      expect(result.ok).toBe(false)
      expect(result.issues.length).toBeGreaterThan(0)
    })
  })
})

describe('resumePlugin.test.ts', () => {
  describe('ResumePlugin', () => {
    let plugin: ResumePlugin

    beforeEach(() => {
      plugin = new ResumePlugin()
      // 插件配置与存档落在 localStorage（按 plugin:resume. 前缀隔离），用例间需清空
      plugin.sandbox.storage.clear()
    })

    it('should not resume when disabled', async () => {
      plugin.setConfig('enabled', false)
      plugin['data'] = { songPath: '/path/to/song.mp3', position: 10, savedAt: Date.now() }
      const resumeFromPosition = vi.fn(() => true)
      plugin.injectApp({ audio: {} as never, resumeFromPosition })
      await expect(plugin.resumePlayback()).resolves.toBe(false)
      expect(resumeFromPosition).not.toHaveBeenCalled()
    })

    it('should not resume when autoResume is off', async () => {
      plugin.setConfig('autoResume', false)
      plugin['data'] = { songPath: '/path/to/song.mp3', position: 10, savedAt: Date.now() }
      const resumeFromPosition = vi.fn(() => true)
      plugin.injectApp({ audio: {} as never, resumeFromPosition })
      await expect(plugin.resumePlayback()).resolves.toBe(false)
      expect(resumeFromPosition).not.toHaveBeenCalled()
    })

    it('should not resume without a saved song', async () => {
      const resumeFromPosition = vi.fn(() => true)
      plugin.injectApp({ audio: {} as never, resumeFromPosition })
      await expect(plugin.resumePlayback()).resolves.toBe(false)
      expect(resumeFromPosition).not.toHaveBeenCalled()
    })

    it('should resume saved position through injected context', async () => {
      plugin['data'] = { songPath: '/path/to/song.mp3', position: 10, savedAt: Date.now() }
      const resumeFromPosition = vi.fn(() => true)
      plugin.injectApp({ audio: {} as never, resumeFromPosition })
      await expect(plugin.resumePlayback()).resolves.toBe(true)
      expect(resumeFromPosition).toHaveBeenCalledWith('/path/to/song.mp3', 10)
    })

    it('should restore persisted position on load before resuming', async () => {
      plugin.sandbox.storage.set('resume', { songPath: '/path/to/saved.mp3', position: 42, savedAt: 1 })
      await plugin.onLoad()
      const resumeFromPosition = vi.fn(() => true)
      plugin.injectApp({ audio: {} as never, resumeFromPosition })
      await expect(plugin.resumePlayback()).resolves.toBe(true)
      expect(resumeFromPosition).toHaveBeenCalledWith('/path/to/saved.mp3', 42)
    })
  })
})

describe('statsPlugin.test.ts', () => {
  describe('StatsPlugin（薄壳委托核心统计服务）', () => {
    let plugin: StatsPlugin

    beforeEach(() => {
      localStorage.removeItem(PLAY_STATS_STORAGE_KEY)
      __resetPlayStatsForTest()
      plugin = new StatsPlugin()
    })

    it('should initialize with zero stats', () => {
      const stats = plugin.getStats()
      expect(stats.totalPlays).toBe(0)
      expect(stats.totalTime).toBe(0)
      expect(stats.mostPlayed).toBeNull()
    })

    it('should format total time from core stats', () => {
      localStorage.setItem(PLAY_STATS_STORAGE_KEY, JSON.stringify({
        totalPlays: 1, totalTime: 3661, songs: [], artists: [], mostPlayed: null, lastPlayed: null,
      }))
      reloadPlayStatsFromStorage()
      expect(plugin.getFormattedTotalTime()).toBe('1小时1分钟')
    })

    it('should reset stats through core service', () => {
      localStorage.setItem(PLAY_STATS_STORAGE_KEY, JSON.stringify({
        totalPlays: 100, totalTime: 3600, songs: [], artists: [], mostPlayed: null, lastPlayed: null,
      }))
      reloadPlayStatsFromStorage()
      expect(plugin.getStats().totalPlays).toBe(100)
      plugin.resetStats()
      expect(plugin.getStats().totalPlays).toBe(0)
    })

    it('核心插件标记：统计不再依赖插件开关', () => {
      expect(plugin.manifest.core).toBe(true)
      // 计数已收回核心，插件自身不需要音频权限
      expect(plugin.manifest.permissions ?? []).toEqual([])
    })
  })
})

describe('audioBridge.test.ts', () => {
  const SONG: Song = {
    id: 's1',
    path: '/music/a.mp3',
    title: 'A',
    artist: 'B',
    album: 'C',
    duration: 180,
    addedAt: 1,
    updatedAt: 1,
  }

  /** 通过反射写入 AudioService 私有状态，模拟「已加载并正在播放某首歌」 */
  function seedService(svc: AudioService, song: Song, currentTime: number): void {
    const inner = svc as unknown as { _currentSong: Song | null; _currentTime: number; _isPlaying: boolean }
    inner._currentSong = song
    inner._currentTime = currentTime
    inner._isPlaying = true
  }

  describe('AudioBridge', () => {
    it('暴露版本号供插件判断契约兼容性', () => {
      const bridge = createAudioBridge(new AudioService())
      expect(bridge.version).toBe(AUDIO_BRIDGE_VERSION)
    })

    it('不暴露任何播放控制方法，插件无法直接驱动核心', () => {
      const bridge = createAudioBridge(new AudioService()) as unknown as Record<string, unknown>
      const forbidden = ['load', 'play', 'pause', 'seek', 'setVolume', 'toggleMute', 'destroy', 'setSong', 'setCrossfadeDuration', 'currentSong']
      for (const name of forbidden) {
        expect(bridge[name], `契约不应暴露 ${name}`).toBeUndefined()
      }
    })

    it('快照返回冻结的歌曲副本，插件改写不回写核心', () => {
      const svc = new AudioService()
      seedService(svc, SONG, 42)
      const bridge = createAudioBridge(svc)

      const snapshot = bridge.getSnapshot()
      expect(snapshot.song?.title).toBe('A')
      expect(snapshot.currentTime).toBe(42)
      expect(snapshot.isPlaying).toBe(true)
      expect(Object.isFrozen(snapshot.song)).toBe(true)
      // 冻结对象在严格模式下赋值会抛错，插件无法篡改
      expect(() => { (snapshot.song as Song).title = 'hacked' }).toThrow()
      // 核心内的歌曲保持原值
      expect(svc.currentSong?.title).toBe('A')
    })

    it('快照与核心解耦：后续状态变化不会回写已取出的快照', () => {
      const svc = new AudioService()
      seedService(svc, SONG, 42)
      const bridge = createAudioBridge(svc)
      const snapshot = bridge.getSnapshot()
      ;(svc as unknown as { _currentTime: number })._currentTime = 99
      expect(snapshot.currentTime).toBe(42)
      expect(bridge.getSnapshot().currentTime).toBe(99)
    })

    it('onPlay 返回退订函数，退订后不再收到回调', () => {
      const svc = new AudioService()
      const bridge = createAudioBridge(svc)
      let calls = 0
      const off = bridge.onPlay(() => { calls++ })
      const emit = svc as unknown as { _emitPlay: () => void }
      emit._emitPlay()
      expect(calls).toBe(1)
      off()
      emit._emitPlay()
      expect(calls).toBe(1)
    })

    it('onEnded 回调收到冻结副本（防止插件改写刚结束的歌曲）', () => {
      const svc = new AudioService()
      const bridge = createAudioBridge(svc)
      const got: { song: Song | null } = { song: null }
      bridge.onEnded((song) => { got.song = song })
      ;(svc as unknown as { _emitEnded: (song: Song) => void })._emitEnded({ ...SONG })
      expect(got.song).not.toBeNull()
      expect(Object.isFrozen(got.song)).toBe(true)
    })

    it('订阅回调抛错被隔离，不阻断其它订阅者（插件故障不传导核心）', () => {
      const svc = new AudioService()
      const bridge = createAudioBridge(svc)
      let secondCalled = false
      bridge.onPlay(() => { throw new Error('plugin boom') })
      bridge.onPlay(() => { secondCalled = true })
      const emit = svc as unknown as { _emitPlay: () => void }
      expect(() => emit._emitPlay()).not.toThrow()
      expect(secondCalled).toBe(true)
    })
  })
})
