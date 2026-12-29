/**
 * 插件机制补齐单测
 *
 * 覆盖：
 * - 插件实例状态与管理器状态同步（BasePlugin.status / error）
 * - 版本兼容性门禁与缺失依赖拒绝加载；依赖加载 / 启用失败向上传播；依赖顺序
 * - 跨插件事件总线（广播到所有订阅者、异常隔离、退订、卸载清理）
 * - 插件上下文工厂：按 manifest.permissions 裁剪 AudioBridge 与续播控制
 * - 配置 Schema：默认值回落、类型校验拒绝非法写入
 * - 宿主事件桥：设置修改 / 日记发布 / 每日记录广播到事件总线
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { resolve } from 'path'
import { PluginManager } from '@/plugins/PluginManager'
import { BasePlugin } from '@/plugins/PluginBase'
import { createPluginContextFactory } from '@/plugins/PluginContext'
import { connectPluginHostEvents } from '@/plugins/hostEvents'
import { SpectrumBackgroundPlugin } from '@/plugins/SpectrumBackgroundPlugin'
import { registerBuiltinPlugins, installBuiltinPlugin } from '@/plugins/registry'
import { validateManifest, checkPluginCompatibility } from '@/plugins/manifest'
import { PluginStatus, SystemEvent, type PluginManifest, type PluginPermission } from '@/plugins/interfaces'
import { AudioService } from '@/services/AudioService'
import { useSettingsStore } from '@/stores/settingsStore'
import { useDiaryStore } from '@/stores/diaryStore'
import type { Song } from '@/types'

const STORAGE_KEY = 'plugin_manager_state'

class MockPlugin extends BasePlugin {
  calls: string[] = []
  constructor(id: string, patch: Partial<PluginManifest> = {}) {
    super({ id, name: id, version: '1.0.0', description: 'mock', author: 'test', ...patch })
  }
  async onLoad() { this.calls.push('load') }
  async onEnable() { this.calls.push('enable') }
  async onDisable() { this.calls.push('disable') }
  async onUninstall() { this.calls.push('uninstall') }
  async onDestroy() { this.calls.push('destroy') }
}

const SONG: Song = {
  id: 's1', path: '/music/a.mp3', title: 'A', artist: 'B', album: 'C',
  duration: 180, addedAt: 1, updatedAt: 1,
}

function seedService(svc: AudioService, song: Song): void {
  const inner = svc as unknown as { _currentSong: Song | null; _currentTime: number; _isPlaying: boolean }
  inner._currentSong = song
  inner._currentTime = 12
  inner._isPlaying = true
}

describe('PluginManager 状态同步', () => {
  let pm: PluginManager

  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY)
    PluginManager['reset']()
    pm = PluginManager.getInstance()
  })

  it('注册 / 加载 / 启用 / 禁用同步到插件实例状态，error 清空', async () => {
    const plugin = new MockPlugin('sync')
    pm.register(plugin)
    expect(plugin.status).toBe(PluginStatus.REGISTERED)
    expect(plugin.error).toBeNull()

    await pm.load('sync')
    expect(plugin.status).toBe(PluginStatus.LOADED)

    await pm.enable('sync')
    expect(plugin.status).toBe(PluginStatus.ENABLED)
    expect(plugin.error).toBeNull()

    await pm.disable('sync')
    expect(plugin.status).toBe(PluginStatus.DISABLED)
  })

  it('启用失败时插件实例进入 ERROR 且携带错误原因', async () => {
    const broken = new (class extends BasePlugin {
      constructor() {
        super({ id: 'broken-sync', name: 'Broken', version: '1.0.0', description: 'broken', author: 'test' })
      }
      async onEnable() { throw new Error('boom') }
    })()
    pm.register(broken)
    const res = await pm.enable('broken-sync')
    expect(res.ok).toBe(false)
    expect(broken.status).toBe(PluginStatus.ERROR)
    expect(broken.error).toContain('boom')
    expect(broken.getSnapshot().status).toBe(PluginStatus.ERROR)
  })

  it('禁用后再次启用不重复执行 onLoad，只重新执行 onEnable', async () => {
    const plugin = new MockPlugin('re-enable')
    pm.register(plugin)
    await pm.enable('re-enable')
    await pm.disable('re-enable')
    await pm.enable('re-enable')
    expect(plugin.calls.filter((c) => c === 'load')).toHaveLength(1)
    expect(plugin.calls.filter((c) => c === 'enable')).toHaveLength(2)
  })

  it('getAllPlugins 返回描述、作者、权限与能力摘要', () => {
    const plugin = new MockPlugin('summary', {
      description: '摘要测试',
      author: 'Tester',
      permissions: ['read:audio'],
      capabilities: ['ui.background'],
    })
    pm.register(plugin)
    const list = pm.getAllPlugins()
    expect(list[0]).toMatchObject({
      id: 'summary',
      description: '摘要测试',
      author: 'Tester',
      permissions: ['read:audio'],
      capabilities: ['ui.background'],
    })
  })
})

describe('PluginManager 兼容性与依赖门禁', () => {
  let pm: PluginManager

  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY)
    PluginManager['reset']()
    pm = PluginManager.getInstance()
  })

  it('单插件兼容性检查：缺失依赖 / 版本不满足', () => {
    const map = new Map<string, PluginManifest>([
      ['a', { id: 'a', name: 'a', version: '1.0.0', description: '', author: '', dependencies: { b: '^2.0.0' } }],
      ['b', { id: 'b', name: 'b', version: '1.2.0', description: '', author: '' }],
      ['c', { id: 'c', name: 'c', version: '1.0.0', description: '', author: '', dependencies: { missing: '*' } }],
    ])
    expect(checkPluginCompatibility('b', map)).toEqual({ ok: true, issues: [] })
    const a = checkPluginCompatibility('a', map)
    expect(a.ok).toBe(false)
    expect(a.issues[0]).toContain('does not satisfy')
    const c = checkPluginCompatibility('c', map)
    expect(c.ok).toBe(false)
    expect(c.issues[0]).toContain('Missing dependency')
  })

  it('版本不兼容时拒绝 load，不执行 onLoad 且记 ERROR', async () => {
    const dep = new MockPlugin('compat-dep')
    dep.manifest.version = '1.0.0'
    pm.register(dep)
    const plugin = new MockPlugin('compat-main', { dependencies: { 'compat-dep': '^2.0.0' } })
    pm.register(plugin)

    const res = await pm.load('compat-main')
    expect(res.ok).toBe(false)
    expect(res.error).toContain('does not satisfy')
    expect(plugin.calls).not.toContain('load')
    expect(plugin.status).toBe(PluginStatus.ERROR)
  })

  it('缺失依赖时拒绝 load 并记 ERROR', async () => {
    const plugin = new MockPlugin('missing-dep', { dependencies: { ghost: '*' } })
    pm.register(plugin)
    const res = await pm.load('missing-dep')
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/Missing dependency/)
    expect(plugin.calls).not.toContain('load')
    expect(plugin.status).toBe(PluginStatus.ERROR)
  })

  it('依赖加载失败时向上传播，父插件不被加载 / 启用', async () => {
    const badDep = new (class extends BasePlugin {
      async onLoad() { throw new Error('dep load boom') }
    })({ id: 'bad-dep', name: 'Bad', version: '1.0.0', description: 'x', author: 'test' })
    pm.register(badDep)
    const parent = new MockPlugin('parent', { dependencies: { 'bad-dep': '*' } })
    pm.register(parent)

    const loadRes = await pm.load('parent')
    expect(loadRes.ok).toBe(false)
    expect(loadRes.error).toContain('Dependency "bad-dep" failed to load')
    expect(parent.calls).not.toContain('load')
    expect(parent.status).toBe(PluginStatus.ERROR)

    const enableRes = await pm.enable('parent')
    expect(enableRes.ok).toBe(false)
    expect(pm.isEnabled('parent')).toBe(false)
  })

  it('依赖按拓扑顺序加载与启用（子先父后）', async () => {
    const order: string[] = []
    const child = new (class extends BasePlugin {
      async onLoad() { order.push('child:load') }
      async onEnable() { order.push('child:enable') }
    })({ id: 'child', name: 'Child', version: '1.0.0', description: 'x', author: 'test' })
    const parent = new (class extends BasePlugin {
      async onLoad() { order.push('parent:load') }
      async onEnable() { order.push('parent:enable') }
    })({ id: 'parent', name: 'Parent', version: '1.0.0', description: 'x', author: 'test', dependencies: { child: '*' } })
    pm.register(parent)
    pm.register(child)

    const res = await pm.enable('parent')
    expect(res.ok).toBe(true)
    expect(order).toEqual(['child:load', 'parent:load', 'child:enable', 'parent:enable'])
    expect(pm.isEnabled('child')).toBe(true)
    expect(pm.isEnabled('parent')).toBe(true)
  })

  it('destroy 不清空持久化启用白名单，重新挂载后可恢复', async () => {
    const plugin = new MockPlugin('persist-me')
    pm.register(plugin)
    await pm.enable('persist-me')
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).enabledPlugins).toEqual(['persist-me'])

    await pm.destroy()
    // 销毁不代表用户改变了启用选择：持久化白名单必须保留
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).enabledPlugins).toEqual(['persist-me'])

    // 模拟重新挂载（StrictMode / 刷新）：同一单例重新注册后应能恢复
    pm.register(new MockPlugin('persist-me'))
    await pm.restoreEnabled()
    expect(pm.isEnabled('persist-me')).toBe(true)
  })

  it('restoreEnabled 会重新读取持久化白名单（内存为空也能恢复）', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabledPlugins: ['from-storage'], timestamp: 1 }))
    const plugin = new MockPlugin('from-storage')
    pm.register(plugin)
    expect(pm.isEnabled('from-storage')).toBe(false)
    await pm.restoreEnabled()
    expect(pm.isEnabled('from-storage')).toBe(true)
    expect(plugin.calls).toContain('enable')
  })

  describe('首次安装默认启用 spectrum-background（与 settings 默认口径对齐）', () => {
    it('无 plugin_manager_state 时默认启用，restoreEnabled 后进入 ENABLED', async () => {
      expect(useSettingsStore.getState().spectrumBackgroundEnabled).toBe(true)
      expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
      registerBuiltinPlugins(pm)
      pm.seedFirstRunEnabled(['spectrum-background'])
      // 同步写入白名单：渲染层首帧即可读到启用态，避免背景层延迟闪烁
      expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).enabledPlugins).toContain('spectrum-background')
      expect(pm.isEnabled('spectrum-background')).toBe(true)
      await pm.restoreEnabled()
      expect(pm['getRecord']('spectrum-background')?.status).toBe(PluginStatus.ENABLED)
    })

    it('已有状态且空白名单（用户主动停用）时不复活', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabledPlugins: [], uninstalledPlugins: [], timestamp: 1 }))
      registerBuiltinPlugins(pm)
      pm.seedFirstRunEnabled(['spectrum-background'])
      expect(pm.isEnabled('spectrum-background')).toBe(false)
      await pm.restoreEnabled()
      expect(pm.isEnabled('spectrum-background')).toBe(false)
      expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).enabledPlugins).not.toContain('spectrum-background')
    })

    it('已卸载的内置插件不复活', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        enabledPlugins: [], uninstalledPlugins: ['spectrum-background'], timestamp: 1,
      }))
      PluginManager['reset']()
      pm = PluginManager.getInstance()
      registerBuiltinPlugins(pm)
      pm.seedFirstRunEnabled(['spectrum-background'])
      expect(pm.isUninstalled('spectrum-background')).toBe(true)
      expect(pm['getRecord']('spectrum-background')).toBeUndefined()
      expect(pm.isEnabled('spectrum-background')).toBe(false)
    })

    it('未注册的插件 id 不写入白名单', () => {
      pm.seedFirstRunEnabled(['spectrum-background'])
      expect(pm.isEnabled('spectrum-background')).toBe(false)
      expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
    })

    it('应用启动引导在注册内置插件后调用 seedFirstRunEnabled，且早于 restoreEnabled', () => {
      const bootstrap = readFileSync(resolve(process.cwd(), 'src/renderer/hooks/useAppBootstrap.ts'), 'utf-8')
      const registerAt = bootstrap.indexOf('registerBuiltinPlugins(pm)')
      const seedAt = bootstrap.indexOf("pm.seedFirstRunEnabled(['spectrum-background'])")
      const restoreAt = bootstrap.indexOf('pm.restoreEnabled()')
      expect(registerAt).toBeGreaterThan(-1)
      expect(seedAt).toBeGreaterThan(registerAt)
      expect(restoreAt).toBeGreaterThan(seedAt)
    })
  })

  it('A3：恢复过程中 destroy 会取消进行中的 enable，不再启用已销毁实例', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabledPlugins: ['slow-plugin'], timestamp: 1 }))
    let release: () => void = () => {}
    const calls: string[] = []
    const plugin = new (class extends BasePlugin {
      async onEnable() {
        calls.push('enable:start')
        await new Promise<void>((resolve) => { release = resolve })
        calls.push('enable:end')
      }
      async onDisable() { calls.push('disable') }
    })({ id: 'slow-plugin', name: 'Slow', version: '1.0.0', description: 'x', author: 'test' })
    pm.register(plugin)

    const restorePromise = pm.restoreEnabled()
    await vi.waitFor(() => expect(calls).toContain('enable:start'))
    await pm.destroy()
    release()
    await restorePromise

    expect(pm.has('slow-plugin')).toBe(false)
    expect(plugin.status).not.toBe(PluginStatus.ENABLED)
    // 即使注册表已被 destroy 清空，晚到的 onEnable 仍应通过 onDisable 回收其建立的副作用
    expect(calls).toContain('disable')
    // 销毁保留用户的启用选择（下次挂载可恢复），但不会启用已销毁实例
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).enabledPlugins).toEqual(['slow-plugin'])
  })

  it('核心插件无需在历史白名单中也会自动恢复启用', async () => {
    const core = new MockPlugin('core-auto', { core: true })
    pm.register(core)
    await pm.restoreEnabled()
    expect(pm.isEnabled('core-auto')).toBe(true)
    expect(core.status).toBe(PluginStatus.ENABLED)
  })

  it('核心插件拒绝停用，但 destroy 仍会强制清理', async () => {
    const core = new MockPlugin('core-one', { core: true })
    pm.register(core)
    await pm.enable('core-one')
    expect(pm.getAllPlugins().find((p) => p.id === 'core-one')?.core).toBe(true)

    const res = await pm.disable('core-one')
    expect(res.ok).toBe(false)
    expect(res.error).toContain('核心插件')
    expect(pm.isEnabled('core-one')).toBe(true)
    expect(core.status).toBe(PluginStatus.ENABLED)

    await pm.destroy()
    expect(core.status).toBe(PluginStatus.DISABLED)
    expect(core.calls).toContain('disable')
  })

  it('C3：updatePluginConfig 按 schema 校验并广播，getAllPlugins 暴露 configSchema 与当前值', () => {
    const plugin = new MockPlugin('cfg-ui', {
      configSchema: {
        opacity: { type: 'number', default: 0.35, label: '不透明度', min: 0.1, max: 0.9, step: 0.05 },
        enabled: { type: 'boolean', default: true, label: '启用' },
      },
    })
    pm.register(plugin)
    const before = pm.getAllPlugins().find((p) => p.id === 'cfg-ui')!
    expect(before.configSchema.opacity).toMatchObject({ min: 0.1, max: 0.9, step: 0.05 })
    expect(before.config).toEqual({ opacity: 0.35, enabled: true })

    const changes: unknown[] = []
    pm.subscribe('ui', SystemEvent.PLUGIN_CONFIG_CHANGED, (d) => { changes.push(d) })

    const bad = pm.updatePluginConfig('cfg-ui', 'opacity', 'not-a-number')
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('opacity')
    expect(changes).toHaveLength(0)

    expect(pm.updatePluginConfig('cfg-ui', 'opacity', 0.5)).toEqual({ ok: true })
    expect(pm.getAllPlugins().find((p) => p.id === 'cfg-ui')!.config.opacity).toBe(0.5)
    expect(changes).toEqual([{ pluginId: 'cfg-ui', key: 'opacity' }])
  })

  it('C4：非核心插件可移除并持久化，register 拒绝，install 重新安装并启用', async () => {
    const removable = new MockPlugin('removable')
    pm.register(removable)
    await pm.enable('removable')

    const res = await pm.uninstall('removable')
    expect(res.ok).toBe(true)
    expect(pm.has('removable')).toBe(false)
    expect(pm.isUninstalled('removable')).toBe(true)
    expect(pm.getUninstalledPluginIds()).toContain('removable')

    // 重启后 registry 未调用前的直接注册也会被拒绝，必须走 install
    expect(pm.register(new MockPlugin('removable')).ok).toBe(false)

    const installed = await pm.install(new MockPlugin('removable'))
    expect(installed.ok).toBe(true)
    expect(pm.has('removable')).toBe(true)
    expect(pm.isUninstalled('removable')).toBe(false)
    expect(pm.isEnabled('removable')).toBe(true)
  })

  it('C4：install 注册成功但启用失败时返回 installed=true / enabled=false', async () => {
    const failing = new (class extends BasePlugin {
      async onEnable() { throw new Error('enable boom') }
    })({ id: 'install-fail', name: 'Fail', version: '1.0.0', description: 'x', author: 'test' })
    const res = await pm.install(failing)
    expect(res).toMatchObject({ ok: false, installed: true, enabled: false })
    expect(res.error).toContain('enable boom')
    expect(pm.has('install-fail')).toBe(true)
    expect(pm.isUninstalled('install-fail')).toBe(false)
    expect(failing.status).toBe(PluginStatus.ERROR)
  })

  it('C4：核心插件不可移除', async () => {
    const core = new MockPlugin('core-remove', { core: true })
    pm.register(core)
    await pm.enable('core-remove')
    const res = await pm.uninstall('core-remove')
    expect(res.ok).toBe(false)
    expect(res.error).toContain('核心插件')
    expect(pm.has('core-remove')).toBe(true)
  })

  it('C4：registry 跳过已移除内置插件，installBuiltinPlugin 可重新安装并启用', async () => {
    registerBuiltinPlugins(pm)
    expect(pm.has('spectrum-background')).toBe(true)
    await pm.uninstall('spectrum-background')
    expect(pm.isUninstalled('spectrum-background')).toBe(true)

    // 模拟重启：销毁并新建单例（持久化状态保留）
    await pm.destroy()
    PluginManager['reset']()
    const pm2 = PluginManager.getInstance()
    registerBuiltinPlugins(pm2)
    expect(pm2.has('spectrum-background')).toBe(false)
    expect(pm2.has('resume')).toBe(true)

    const res = await installBuiltinPlugin(pm2, 'spectrum-background')
    expect(res.ok).toBe(true)
    expect(pm2.has('spectrum-background')).toBe(true)
    expect(pm2.isUninstalled('spectrum-background')).toBe(false)
    expect(pm2.isEnabled('spectrum-background')).toBe(true)
  })

  it('禁用被依赖插件时先禁用依赖它的插件', async () => {
    const child = new MockPlugin('base-child')
    const parent = new MockPlugin('base-parent', { dependencies: { 'base-child': '*' } })
    pm.register(child)
    pm.register(parent)
    await pm.enable('base-parent')
    expect(pm.isEnabled('base-parent')).toBe(true)

    await pm.disable('base-child')
    expect(pm.isEnabled('base-child')).toBe(false)
    expect(pm.isEnabled('base-parent')).toBe(false)
  })
})

describe('PluginManager 事件总线', () => {
  let pm: PluginManager

  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY)
    PluginManager['reset']()
    pm = PluginManager.getInstance()
  })

  it('广播到达所有订阅者，单个回调异常不影响其他订阅者', () => {
    const gotA: unknown[] = []
    const gotB: unknown[] = []
    pm.subscribe('a', SystemEvent.SETTINGS_CHANGED, (d) => { gotA.push(d) })
    pm.subscribe('b', SystemEvent.SETTINGS_CHANGED, (d) => { gotB.push(d) })
    pm.subscribe('c', SystemEvent.SETTINGS_CHANGED, () => { throw new Error('handler boom') })

    expect(pm.hasSubscribers(SystemEvent.SETTINGS_CHANGED)).toBe(true)
    expect(() => pm.broadcast('host', SystemEvent.SETTINGS_CHANGED, { keys: ['theme'] })).not.toThrow()
    expect(gotA).toEqual([{ keys: ['theme'] }])
    expect(gotB).toEqual([{ keys: ['theme'] }])
  })

  it('退订后不再收到广播；无订阅时 hasSubscribers 为 false', () => {
    let count = 0
    const handler = () => { count++ }
    pm.subscribe('a', SystemEvent.AUDIO_PLAY, handler)
    pm.broadcast('host', SystemEvent.AUDIO_PLAY, {})
    expect(count).toBe(1)
    pm.unsubscribe('a', SystemEvent.AUDIO_PLAY, handler)
    pm.broadcast('host', SystemEvent.AUDIO_PLAY, {})
    expect(count).toBe(1)
    expect(pm.hasSubscribers(SystemEvent.AUDIO_PLAY)).toBe(false)
  })

  it('插件间 on / emit 可互相通信（BasePlugin 经上下文事件总线，需声明 emits）', async () => {
    const svc = new AudioService()
    pm.setContextFactory(createPluginContextFactory({
      audio: svc,
      seekTo: () => false,
      pluginManager: pm,
    }))
    const listener = new MockPlugin('listener')
    const emitter = new MockPlugin('emitter', { emits: [SystemEvent.DIARY_RECORDED] })
    pm.register(listener)
    pm.register(emitter)

    const received: unknown[] = []
    listener.on(SystemEvent.DIARY_RECORDED, (d) => { received.push(d) })
    emitter.emit(SystemEvent.DIARY_RECORDED, { date: '2026-12-20' })
    expect(received).toEqual([{ date: '2026-12-20' }])
  })

  it('B4：仅 host 或 manifest.emits 已声明的插件可广播，未知事件 / 未注册来源 / 未声明事件被丢弃', () => {
    const got: unknown[] = []
    pm.subscribe('listener', SystemEvent.AUDIO_PLAY, (d) => { got.push(d) })

    // 宿主可广播
    pm.broadcast('host', SystemEvent.AUDIO_PLAY, { from: 'host' })
    expect(got).toEqual([{ from: 'host' }])

    // 未注册来源伪造
    pm.broadcast('ghost', SystemEvent.AUDIO_PLAY, { from: 'ghost' })
    // 未知事件类型
    pm.broadcast('host', 'not:a-real-event' as SystemEvent, { from: 'unknown' })
    expect(got).toHaveLength(1)

    // 已注册但未在 manifest.emits 声明 → 丢弃
    pm.register(new MockPlugin('undeclared'))
    pm.broadcast('undeclared', SystemEvent.AUDIO_PLAY, { from: 'undeclared' })
    expect(got).toHaveLength(1)

    // 已声明 → 放行
    pm.register(new MockPlugin('declared', { emits: [SystemEvent.AUDIO_PLAY] }))
    pm.broadcast('declared', SystemEvent.AUDIO_PLAY, { from: 'declared' })
    expect(got).toHaveLength(2)
    expect(got[1]).toEqual({ from: 'declared' })
  })

  it('B4：上下文 $pluginManager 绑定插件身份，无法伪造宿主 / 他人来源且卸载可清理', async () => {
    localStorage.removeItem(STORAGE_KEY)
    PluginManager['reset']()
    const localPm = PluginManager.getInstance()
    const received: unknown[] = []
    localPm.subscribe('listener', SystemEvent.AUDIO_PLAY, (d) => { received.push(d) })
    const svc = new AudioService()
    const factory = createPluginContextFactory({
      audio: svc,
      seekTo: () => false,
      pluginManager: localPm,
    })
    localPm.setContextFactory(factory)

    // 未声明 emits 的插件：即使向上下文传入 'host' 试图伪造宿主，也只会按自身身份广播并被丢弃
    const noEmit = new MockPlugin('no-emit')
    localPm.register(noEmit)
    const noEmitCtx = factory(noEmit)
    noEmitCtx.$pluginManager?.broadcast('host', SystemEvent.AUDIO_PLAY, { spoof: 'host' })
    expect(received).toEqual([])

    // 已声明 emits 的插件：通过上下文伪造 sourceId 仍按自身身份放行
    const allowed = new MockPlugin('allowed-emit', { emits: [SystemEvent.AUDIO_PLAY] })
    localPm.register(allowed)
    const allowedCtx = factory(allowed)
    allowedCtx.$pluginManager?.broadcast('someone-else', SystemEvent.AUDIO_PLAY, { ok: 1 })
    expect(received).toEqual([{ ok: 1 }])

    // 试图用他人 id 订阅以逃避卸载清理：作用域总线强制绑定自身 id，卸载时仍被移除
    const leaked: unknown[] = []
    const spoofer = new MockPlugin('spoofer')
    localPm.register(spoofer)
    const spoofCtx = factory(spoofer)
    spoofCtx.$pluginManager?.subscribe('victim', SystemEvent.AUDIO_PAUSE, (d) => { leaked.push(d) })
    await localPm.uninstall('spoofer')
    localPm.broadcast('host', SystemEvent.AUDIO_PAUSE, {})
    expect(leaked).toEqual([])
  })

  it('B4：未知事件不会被登记为订阅', () => {
    pm.subscribe('a', 'bad:event' as SystemEvent, () => {})
    expect(pm.hasSubscribers('bad:event' as SystemEvent)).toBe(false)
  })

  it('卸载插件时清理其事件订阅', async () => {
    const plugin = new MockPlugin('leaky')
    pm.register(plugin)
    pm.subscribe('leaky', SystemEvent.AUDIO_PAUSE, () => {})
    expect(pm.hasSubscribers(SystemEvent.AUDIO_PAUSE)).toBe(true)
    await pm.uninstall('leaky')
    expect(pm.hasSubscribers(SystemEvent.AUDIO_PAUSE)).toBe(false)
  })
})

describe('PluginContext 权限裁剪', () => {
  function buildFactory(seekTo = vi.fn(() => true)) {
    const svc = new AudioService()
    seedService(svc, SONG)
    const factory = createPluginContextFactory({ audio: svc, seekTo, pluginManager: PluginManager.getInstance() })
    return { svc, seekTo, factory }
  }

  it('声明 read:audio 才可读取快照与订阅音频事件', () => {
    const { svc, factory } = buildFactory()
    const allowed = new MockPlugin('allowed', { permissions: ['read:audio'] })
    const snapshot = factory(allowed).audio.getSnapshot()
    expect(snapshot.song?.title).toBe('A')
    expect(Object.isFrozen(snapshot.song)).toBe(true)

    const denied = new MockPlugin('denied')
    const deniedBridge = factory(denied).audio
    expect(deniedBridge.getSnapshot().song).toBeNull()
    expect(deniedBridge.getSnapshot().isPlaying).toBe(false)
    let called = false
    const unsub = deniedBridge.onPlay(() => { called = true })
    ;(svc as unknown as { _emitPlay: () => void })._emitPlay()
    expect(called).toBe(false)
    expect(typeof unsub).toBe('function')
  })

  it('声明 control:audio 才可调用 resumeFromPosition', () => {
    const { seekTo, factory } = buildFactory()
    const noCtrl = new MockPlugin('no-ctrl', { permissions: ['read:audio'] })
    expect(factory(noCtrl).resumeFromPosition('/music/a.mp3', 30)).toBe(false)
    expect(seekTo).not.toHaveBeenCalled()

    const withCtrl = new MockPlugin('with-ctrl', { permissions: ['read:audio', 'control:audio'] })
    expect(factory(withCtrl).resumeFromPosition('/music/a.mp3', 30)).toBe(true)
    expect(seekTo).toHaveBeenCalledWith('/music/a.mp3', 30)
  })

  it('hasPermission 对未声明权限返回 false', () => {
    const plugin = new MockPlugin('perm-check', { permissions: ['read:audio'] })
    expect(plugin.hasPermission('read:audio' as PluginPermission)).toBe(true)
    expect(plugin.hasPermission('control:audio' as PluginPermission)).toBe(false)
    expect(new MockPlugin('none').hasPermission('read:audio' as PluginPermission)).toBe(false)
  })

  it('频谱模式经上下文注入（未注入时回落默认模式）', () => {
    const svc = new AudioService()
    const factory = createPluginContextFactory({
      audio: svc,
      seekTo: () => false,
      pluginManager: PluginManager.getInstance(),
      getSpectrumMode: () => 'fire',
    })
    const bg = new SpectrumBackgroundPlugin()
    const base = factory(bg)
    expect(base.getSpectrumMode?.()).toBe('fire')
    bg.injectApp(base)
    expect(bg.getMode()).toBe('fire')
    // 未注入读取器时回落默认模式
    bg.injectApp({ audio: base.audio, resumeFromPosition: base.resumeFromPosition })
    expect(bg.getMode()).toBe('particles')
  })

  it('边界守护：plugins/ 下所有插件实现不得在运行期直接依赖 stores / services / hooks', () => {
    const pluginDir = resolve(process.cwd(), 'src/renderer/plugins')
    /** 宿主胶水层（允许依赖核心模块）；其余 .ts 均视为插件实现，自动纳入守护 */
    const HOST_GLUE_FILES = new Set([
      'AudioBridge.ts', 'hostEvents.ts', 'interfaces.ts', 'manifest.ts',
      'PluginBase.ts', 'PluginContext.ts', 'PluginManager.ts', 'pluginDataTransfer.ts',
      'registry.ts', 'sandbox.ts',
    ])
    const pluginFiles = readdirSync(pluginDir)
      .filter((f) => f.endsWith('.ts') && !HOST_GLUE_FILES.has(f))
    // 防止目录改名 / 空扫描导致守护形同虚设
    expect(pluginFiles).toEqual(expect.arrayContaining([
      'StatsPlugin.ts', 'ResumePlugin.ts', 'SpectrumBackgroundPlugin.ts',
    ]))

    /** 提取运行期 import 来源（忽略 `import type`）；覆盖多行导入与副作用导入 */
    const runtimeImportSources = (src: string): string[] => {
      const sources: string[] = []
      for (const m of src.matchAll(/^\s*import\s+(?!type\b)[\s\S]*?from\s+['"]([^'"]+)['"]/gm)) {
        sources.push(m[1])
      }
      for (const m of src.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) {
        sources.push(m[1])
      }
      return sources
    }
    const FORBIDDEN = /^@\/(?:stores|services|hooks)\//
    /** 唯一白名单：核心插件 stats 的薄壳委托目标（数据已收回核心服务） */
    const ALLOWED = new Map<string, Set<string>>([
      ['StatsPlugin.ts', new Set(['@/services/playStats'])],
    ])

    // 守护自检：确保解析器能识别运行期导入、多行导入，并忽略 import type（防止空扫描）
    expect(runtimeImportSources("import { BasePlugin } from './PluginBase'")).toEqual(['./PluginBase'])
    expect(runtimeImportSources("import type { X } from '@/stores/uiStore'")).toEqual([])
    expect(runtimeImportSources("import {\n  a,\n} from '@/services/playStats'")).toEqual(['@/services/playStats'])
    expect(runtimeImportSources("import '@/stores/uiStore'")).toEqual(['@/stores/uiStore'])

    for (const file of pluginFiles) {
      const src = readFileSync(resolve(pluginDir, file), 'utf-8')
      const allowed = ALLOWED.get(file) ?? new Set<string>()
      const violations = runtimeImportSources(src)
        .filter((source) => FORBIDDEN.test(source) && !allowed.has(source))
      expect(violations, `${file} 违反插件边界，禁止直接依赖：${violations.join(', ')}`).toEqual([])
    }

    // 白名单仅限显式标记 core 的核心插件，避免普通插件借核心服务绕过边界
    const statsSrc = readFileSync(resolve(pluginDir, 'StatsPlugin.ts'), 'utf-8')
    expect(statsSrc).toContain('core: true')
  })

  it('setContextFactory 在插件注册时自动注入上下文（含事后设置工厂）', () => {
    const { factory } = buildFactory()
    PluginManager['reset']()
    localStorage.removeItem(STORAGE_KEY)
    const pm = PluginManager.getInstance()

    const preRegistered = new MockPlugin('pre')
    pm.register(preRegistered)
    expect(preRegistered.getSnapshot().hasAppContext).toBe(false)

    pm.setContextFactory(factory)
    expect(preRegistered.getSnapshot().hasAppContext).toBe(true)

    const later = new MockPlugin('later')
    pm.register(later)
    expect(later.getSnapshot().hasAppContext).toBe(true)
  })
})

describe('PluginBase 配置 Schema', () => {
  it('缺省时回落 schema 默认值，非法类型拒绝写入', () => {
    const plugin = new MockPlugin('cfg', {
      configSchema: {
        count: { type: 'number', default: 3, label: '数量' },
        enabled: { type: 'boolean', default: true, label: '启用' },
        name: { type: 'string', default: 'x', label: '名称' },
      },
    })
    expect(plugin.getConfig('count')).toBe(3)
    expect(plugin.getConfig('count', 99)).toBe(3)
    expect(plugin.getConfig('enabled')).toBe(true)
    expect(plugin.getConfig('name')).toBe('x')

    expect(plugin.setConfig('count', 'not-a-number')).toBe(false)
    expect(plugin.getConfig('count')).toBe(3)
    expect(plugin.setConfig('count', Number.NaN)).toBe(false)
    expect(plugin.setConfig('enabled', 1)).toBe(false)
    expect(plugin.setConfig('name', 'ok')).toBe(true)
    expect(plugin.getConfig('name')).toBe('ok')
    expect(plugin.setConfig('count', 7)).toBe(true)
    expect(plugin.getConfig('count')).toBe(7)
  })

  it('未声明 schema 的键可自由存取，非对象配置损坏时回落默认值', () => {
    const plugin = new MockPlugin('cfg-free')
    expect(plugin.setConfig('custom', { a: 1 })).toBe(true)
    expect(plugin.getConfig('custom')).toEqual({ a: 1 })

    plugin.sandbox.storage.set('config', 'corrupted')
    expect(plugin.getConfig('custom', 'fallback')).toBe('fallback')
  })
})

describe('宿主事件桥 connectPluginHostEvents', () => {
  let pm: PluginManager

  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY)
    PluginManager['reset']()
    pm = PluginManager.getInstance()
    useDiaryStore.setState({ dailyRecords: {}, posts: [], calendarEvents: {} })
  })

  it('设置变更 / 日记发布 / 每日听歌记录广播到事件总线，解除后停止', () => {
    const events: Array<{ event: SystemEvent; data: unknown }> = []
    for (const ev of [SystemEvent.SETTINGS_CHANGED, SystemEvent.DIARY_POST_SAVED, SystemEvent.DIARY_RECORDED]) {
      pm.subscribe('watcher', ev, (data) => { events.push({ event: ev, data }) })
    }
    const disconnect = connectPluginHostEvents(pm)
    const prevRemember = useSettingsStore.getState().rememberLastPosition
    try {
      useSettingsStore.getState().updateSetting('rememberLastPosition', !prevRemember)
      const settingsEvent = events.find((e) => e.event === SystemEvent.SETTINGS_CHANGED)
      expect(settingsEvent).toBeDefined()
      expect((settingsEvent!.data as { keys: string[] }).keys).toContain('rememberLastPosition')

      useDiaryStore.getState().publishPost('今天听了一首老歌', '怀旧')
      const postEvent = events.find((e) => e.event === SystemEvent.DIARY_POST_SAVED)
      expect(postEvent?.data).toMatchObject({ mood: '怀旧' })

      useDiaryStore.getState().recordPlayEnd(
        { path: '/music/a.mp3', title: 'A', artist: 'B', album: 'C', duration: 180 },
        30,
      )
      const diaryEvent = events.find((e) => e.event === SystemEvent.DIARY_RECORDED)
      expect(diaryEvent?.data).toMatchObject({ playCount: 1, totalListenSeconds: 30 })
    } finally {
      useSettingsStore.getState().updateSetting('rememberLastPosition', prevRemember)
      disconnect()
      useDiaryStore.setState({ dailyRecords: {}, posts: [], calendarEvents: {} })
    }

    // 解除后不再收到宿主事件
    const before = events.length
    useDiaryStore.getState().publishPost('解除后的发布')
    expect(events.length).toBe(before)
    useDiaryStore.setState({ dailyRecords: {}, posts: [], calendarEvents: {} })
  })
})

describe('manifest 校验补充', () => {
  it('permissions 非数组 / dependencies 非对象会报错', () => {
    const badPerm = validateManifest({
      id: 'bad-perm', name: 'x', version: '1.0.0', description: 'x', author: 'x',
      permissions: 'read:audio' as unknown as PluginPermission[],
    })
    expect(badPerm.valid).toBe(false)
    expect(badPerm.errors.join()).toContain('permissions')

    const badDeps = validateManifest({
      id: 'bad-deps', name: 'x', version: '1.0.0', description: 'x', author: 'x',
      dependencies: [] as unknown as Record<string, string>,
    })
    expect(badDeps.valid).toBe(false)
    expect(badDeps.errors.join()).toContain('dependencies')
  })

  it('B4：emits 非数组报错，未知事件仅警告', () => {
    const badEmits = validateManifest({
      id: 'bad-emits', name: 'x', version: '1.0.0', description: 'x', author: 'x',
      emits: 'audio:play' as unknown as SystemEvent[],
    })
    expect(badEmits.valid).toBe(false)
    expect(badEmits.errors.join()).toContain('emits')

    const unknownEmit = validateManifest({
      id: 'unknown-emit', name: 'x', version: '1.0.0', description: 'x', author: 'x',
      emits: ['not:real' as SystemEvent],
    })
    expect(unknownEmit.valid).toBe(true)
    expect(unknownEmit.warnings.join()).toContain('Unknown emitted event')
  })

  it('保留来源标识 host / ui 不可作为插件 id', () => {
    for (const id of ['host', 'ui']) {
      const res = validateManifest({ id, name: 'x', version: '1.0.0', description: 'x', author: 'x' })
      expect(res.valid).toBe(false)
      expect(res.errors.join()).toContain('reserved')
    }
    PluginManager['reset']()
    const localPm = PluginManager.getInstance()
    expect(localPm.register(new MockPlugin('host')).ok).toBe(false)
    expect(localPm.register(new MockPlugin('ui')).ok).toBe(false)
    expect(localPm.has('host')).toBe(false)
    expect(localPm.has('ui')).toBe(false)
    PluginManager['reset']()
  })
})

describe('沙箱资源回收（停用 / 失败 / 卸载）', () => {
  let pm: PluginManager
  let svc: AudioService

  beforeEach(() => {
    localStorage.clear()
    PluginManager['reset']()
    pm = PluginManager.getInstance()
    svc = new AudioService()
    pm.setContextFactory(createPluginContextFactory({
      audio: svc,
      seekTo: () => false,
      pluginManager: pm,
    }))
  })

  afterEach(() => {
    PluginManager['reset']()
    localStorage.clear()
  })

  class LeakyRuntimePlugin extends BasePlugin {
    paused = 0
    playEvents = 0
    throwOnDisable = false
    throwOnEnable = false
    throwOnLoad = false

    constructor(id: string) {
      super({
        id,
        name: id,
        version: '1.0.0',
        description: 'leaky',
        author: 'test',
        permissions: ['read:audio'],
      })
    }

    async onLoad() {
      if (this.throwOnLoad) {
        this.sandbox.timers.setInterval(() => {}, 1000)
        throw new Error('load boom')
      }
    }

    async onEnable() {
      this.sandbox.timers.setInterval(() => {}, 1000)
      this.on(SystemEvent.AUDIO_PLAY, () => { this.playEvents++ })
      this._app?.audio.onPause(() => { this.paused++ })
      if (this.throwOnEnable) throw new Error('enable boom')
    }

    async onDisable() {
      if (this.throwOnDisable) throw new Error('disable boom')
    }
  }

  it('停用插件回收定时器、事件总线与音频桥订阅（onDisable 未清理时兜底）', async () => {
    const plugin = new LeakyRuntimePlugin('leak-disable')
    pm.register(plugin)
    await pm.enable('leak-disable')
    expect(plugin.sandbox.timers.count).toBe(1)
    expect(pm.hasSubscribers(SystemEvent.AUDIO_PLAY)).toBe(true)
    pm.broadcast('host', SystemEvent.AUDIO_PLAY, {})
    expect(plugin.playEvents).toBe(1)
    ;(svc as unknown as { _emitPause: () => void })._emitPause()
    expect(plugin.paused).toBe(1)

    await pm.disable('leak-disable')

    expect(plugin.sandbox.timers.count).toBe(0)
    expect(pm.hasSubscribers(SystemEvent.AUDIO_PLAY)).toBe(false)
    pm.broadcast('host', SystemEvent.AUDIO_PLAY, {})
    expect(plugin.playEvents).toBe(1)
    ;(svc as unknown as { _emitPause: () => void })._emitPause()
    expect(plugin.paused).toBe(1)

    // 再次启用：重新打开定时器追踪并恢复订阅
    await pm.enable('leak-disable')
    expect(plugin.sandbox.timers.count).toBe(1)
    expect(pm.hasSubscribers(SystemEvent.AUDIO_PLAY)).toBe(true)
    pm.broadcast('host', SystemEvent.AUDIO_PLAY, {})
    expect(plugin.playEvents).toBe(2)
    ;(svc as unknown as { _emitPause: () => void })._emitPause()
    expect(plugin.paused).toBe(2)
  })

  it('onDisable 抛错时仍强制回收沙盒资源并返回失败原因', async () => {
    const plugin = new LeakyRuntimePlugin('leak-disable-throw')
    plugin.throwOnDisable = true
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      pm.register(plugin)
      await pm.enable('leak-disable-throw')
      expect(plugin.sandbox.timers.count).toBe(1)

      const res = await pm.disable('leak-disable-throw')
      expect(res.ok).toBe(false)
      expect(res.error).toContain('disable boom')
      expect(plugin.status).toBe(PluginStatus.ERROR)
      expect(plugin.sandbox.timers.count).toBe(0)
      expect(pm.hasSubscribers(SystemEvent.AUDIO_PLAY)).toBe(false)
      ;(svc as unknown as { _emitPause: () => void })._emitPause()
      expect(plugin.paused).toBe(0)
    } finally {
      errSpy.mockRestore()
    }
  })

  it('启用 / 加载失败路径回收半初始化资源', async () => {
    const plugin = new LeakyRuntimePlugin('leak-enable-fail')
    plugin.throwOnEnable = true
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      pm.register(plugin)
      const res = await pm.enable('leak-enable-fail')
      expect(res.ok).toBe(false)
      expect(plugin.sandbox.timers.count).toBe(0)
      expect(pm.hasSubscribers(SystemEvent.AUDIO_PLAY)).toBe(false)
      ;(svc as unknown as { _emitPause: () => void })._emitPause()
      expect(plugin.paused).toBe(0)

      const loadFail = new LeakyRuntimePlugin('leak-load-fail')
      loadFail.throwOnLoad = true
      pm.register(loadFail)
      const loadRes = await pm.load('leak-load-fail')
      expect(loadRes.ok).toBe(false)
      expect(loadFail.sandbox.timers.count).toBe(0)
    } finally {
      errSpy.mockRestore()
    }
  })

  it('卸载强制清理插件存储（onUninstall 未清理 / 抛错同样生效）', async () => {
    const plain = new MockPlugin('leak-uninstall')
    pm.register(plain)
    plain.sandbox.storage.set('secret', { token: 'x' })
    // 绕过 API 直接写入的同前缀键也由 clear() 全量兜底清理
    localStorage.setItem('plugin:leak-uninstall.raw', JSON.stringify('bypass'))
    const res = await pm.uninstall('leak-uninstall')
    expect(res.ok).toBe(true)
    expect(localStorage.getItem('plugin:leak-uninstall.secret')).toBeNull()
    expect(localStorage.getItem('plugin:leak-uninstall.raw')).toBeNull()
    expect(plain.sandbox.storage.keys()).toEqual([])
    // 卸载后沙盒关闭：迟到的超时钩子再写存储 / 调度定时器均被拒绝
    plain.sandbox.storage.set('late', { leaked: true })
    plain.sandbox.timers.setInterval(() => {}, 50)
    expect(localStorage.getItem('plugin:leak-uninstall.late')).toBeNull()
    expect(plain.sandbox.timers.count).toBe(0)

    const failing = new (class extends BasePlugin {
      async onUninstall() { throw new Error('uninstall boom') }
    })({ id: 'leak-uninstall-fail', name: 'f', version: '1.0.0', description: 'x', author: 't' })
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      pm.register(failing)
      failing.sandbox.storage.set('secret', 1)
      const failRes = await pm.uninstall('leak-uninstall-fail')
      expect(failRes.ok).toBe(true)
      expect(localStorage.getItem('plugin:leak-uninstall-fail.secret')).toBeNull()
      expect(pm.isUninstalled('leak-uninstall-fail')).toBe(true)

      // onDisable 钩子失败也不阻止卸载，且同样清理存储
      const disableFail = new LeakyRuntimePlugin('leak-uninstall-disable-fail')
      disableFail.throwOnDisable = true
      pm.register(disableFail)
      await pm.enable('leak-uninstall-disable-fail')
      disableFail.sandbox.storage.set('secret', 1)
      const uninstallRes = await pm.uninstall('leak-uninstall-disable-fail')
      expect(uninstallRes.ok).toBe(true)
      expect(localStorage.getItem('plugin:leak-uninstall-disable-fail.secret')).toBeNull()
      expect(pm.isUninstalled('leak-uninstall-disable-fail')).toBe(true)
    } finally {
      errSpy.mockRestore()
    }
  })

  it('销毁保留插件存储但关闭沙盒，阻止晚到写入 / 定时器', async () => {
    const plugin = new MockPlugin('destroy-close')
    pm.register(plugin)
    plugin.sandbox.storage.set('keep', 1)
    await pm.destroy()
    expect(localStorage.getItem('plugin:destroy-close.keep')).not.toBeNull()
    plugin.sandbox.storage.set('late', 1)
    plugin.sandbox.timers.setInterval(() => {}, 10)
    expect(localStorage.getItem('plugin:destroy-close.late')).toBeNull()
    expect(plugin.sandbox.timers.count).toBe(0)
  })

  it('setContextFactory 热替换回收旧上下文的音频桥订阅', async () => {
    const plugin = new LeakyRuntimePlugin('hot-recontext')
    pm.register(plugin)
    await pm.enable('hot-recontext')
    ;(svc as unknown as { _emitPause: () => void })._emitPause()
    expect(plugin.paused).toBe(1)

    const svc2 = new AudioService()
    pm.setContextFactory(createPluginContextFactory({
      audio: svc2,
      seekTo: () => false,
      pluginManager: pm,
    }))
    ;(svc as unknown as { _emitPause: () => void })._emitPause()
    expect(plugin.paused).toBe(1)
  })
})
