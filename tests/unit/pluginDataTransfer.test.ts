/**
 * 插件配置 / 数据导出导入单测
 *
 * 覆盖：
 * - buildPluginDataPackage：导出已注册插件的配置与沙盒存储（config 不重复进 storage）；
 * - importPluginData：合并写入（导入值覆盖同名键、本地独有键保留）、配置变更广播；
 * - 跳过未安装插件、非法配置类型拒绝、数值越界按 schema clamp；
 * - 整包校验：格式 / 版本 / 非法 id / 重复 id / 保留键 / 原型污染均拒绝且不写数据；
 * - 核心统计存储随插件数据导出导入并同步核心统计服务内存态。
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { PluginManager } from '@/plugins/PluginManager'
import { BasePlugin } from '@/plugins/PluginBase'
import { StatsPlugin } from '@/plugins/StatsPlugin'
import {
  buildPluginDataPackage,
  validatePluginDataPackage,
  importPluginData,
} from '@/plugins/pluginDataTransfer'
import { SystemEvent, type PluginManifest } from '@/plugins/interfaces'
import { PLUGIN_DATA_FORMAT, PLUGIN_DATA_FORMAT_VERSION } from '@/types/pluginData'
import {
  getPlayStats,
  reloadPlayStatsFromStorage,
  resetPlayStats,
  __resetPlayStatsForTest,
} from '@/services/playStats'

class ConfigurablePlugin extends BasePlugin {
  constructor(id: string, patch: Partial<PluginManifest> = {}) {
    super({
      id,
      name: `插件-${id}`,
      version: '1.0.0',
      description: 'mock',
      author: 'test',
      configSchema: {
        opacity: { type: 'number', default: 0.35, label: '不透明度', min: 0.1, max: 0.9 },
        enabled: { type: 'boolean', default: true, label: '启用' },
        label: { type: 'string', default: 'x', label: '标签' },
      },
      ...patch,
    })
  }
}

describe('插件数据导出导入', () => {
  let pm: PluginManager

  beforeEach(() => {
    localStorage.clear()
    PluginManager['reset']()
    __resetPlayStatsForTest()
    pm = PluginManager.getInstance()
  })

  afterEach(() => {
    __resetPlayStatsForTest()
    PluginManager['reset']()
    localStorage.clear()
  })

  it('buildPluginDataPackage 导出配置与沙盒存储，config 不重复进 storage', () => {
    const plugin = new ConfigurablePlugin('alpha')
    pm.register(plugin)
    pm.updatePluginConfig('alpha', 'opacity', 0.5)
    plugin.sandbox.storage.set('resume', { songPath: '/a.mp3', position: 12, savedAt: 1 })
    plugin.sandbox.storage.set('tags', ['a', 'b'])

    const pkg = buildPluginDataPackage(pm)
    expect(pkg.format).toBe(PLUGIN_DATA_FORMAT)
    expect(pkg.version).toBe(PLUGIN_DATA_FORMAT_VERSION)
    expect(typeof pkg.exportedAt).toBe('string')

    const entry = pkg.plugins.find((item) => item.id === 'alpha')!
    expect(entry.name).toBe('插件-alpha')
    expect(entry.version).toBe('1.0.0')
    expect(entry.config).toEqual({ opacity: 0.5 })
    expect(entry.storage).toEqual({
      resume: { songPath: '/a.mp3', position: 12, savedAt: 1 },
      tags: ['a', 'b'],
    })
    expect(entry.storage).not.toHaveProperty('config')
  })

  it('导入合并配置与存储：同名键以导入值为准，本地独有键保留，配置变更广播', () => {
    const plugin = new ConfigurablePlugin('alpha')
    pm.register(plugin)
    pm.updatePluginConfig('alpha', 'opacity', 0.2)
    pm.updatePluginConfig('alpha', 'enabled', false)
    plugin.sandbox.storage.set('localOnly', 'keep')
    plugin.sandbox.storage.set('resume', { songPath: '/old.mp3', position: 1 })

    const changes: unknown[] = []
    pm.subscribe('ui', SystemEvent.PLUGIN_CONFIG_CHANGED, (data) => { changes.push(data) })

    const res = importPluginData(pm, {
      format: PLUGIN_DATA_FORMAT,
      version: PLUGIN_DATA_FORMAT_VERSION,
      exportedAt: new Date().toISOString(),
      plugins: [{
        id: 'alpha',
        config: { opacity: 0.8 },
        storage: { resume: { songPath: '/new.mp3', position: 30 }, extra: 1 },
      }],
    })

    expect(res.ok).toBe(true)
    expect(res.errors).toEqual([])
    expect(res.stats).toEqual({
      pluginsApplied: 1,
      configKeysApplied: 1,
      storageKeysApplied: 2,
      skippedPlugins: [],
      rejectedConfigKeys: [],
    })
    expect(plugin.getConfig('opacity')).toBe(0.8)
    // 本地独有配置 / 存储键保留
    expect(plugin.getConfig('enabled')).toBe(false)
    expect(plugin.sandbox.storage.get('localOnly')).toBe('keep')
    // 同名存储键以导入值为准
    expect(plugin.sandbox.storage.get('resume')).toEqual({ songPath: '/new.mp3', position: 30 })
    expect(plugin.sandbox.storage.get('extra')).toBe(1)
    // 配置写入走 updatePluginConfig：UI / 插件订阅方能实时响应
    expect(changes).toEqual([{ pluginId: 'alpha', key: 'opacity' }])
  })

  it('跳过未安装 / 已移除插件，拒绝类型不符配置，数值越界按 schema clamp', () => {
    const plugin = new ConfigurablePlugin('alpha')
    pm.register(plugin)
    pm.updatePluginConfig('alpha', 'enabled', false)

    const res = importPluginData(pm, {
      format: PLUGIN_DATA_FORMAT,
      version: PLUGIN_DATA_FORMAT_VERSION,
      plugins: [
        { id: 'removed-plugin', config: { a: 1 }, storage: { x: 1 } },
        { id: 'alpha', config: { opacity: 5, enabled: 'yes', label: 'ok' }, storage: {} },
      ],
    })

    expect(res.ok).toBe(true)
    expect(res.stats.skippedPlugins).toEqual(['removed-plugin'])
    expect(res.stats.rejectedConfigKeys).toEqual(['alpha.enabled'])
    expect(res.stats.configKeysApplied).toBe(2)
    expect(res.stats.storageKeysApplied).toBe(0)
    expect(res.stats.pluginsApplied).toBe(1)
    // 数值 clamp 到 schema max；类型不符被拒保持原值；合法字符串正常写入
    expect(plugin.getConfig('opacity')).toBe(0.9)
    expect(plugin.getConfig('enabled')).toBe(false)
    expect(plugin.getConfig('label')).toBe('ok')
  })

  it('非法包整包拒绝且不写入任何数据', () => {
    const plugin = new ConfigurablePlugin('alpha')
    pm.register(plugin)

    const invalidPayloads: unknown[] = [
      null,
      'not-a-package',
      {},
      { format: 'wrong', version: 1, plugins: [] },
      { format: PLUGIN_DATA_FORMAT, version: 99, plugins: [] },
      { format: PLUGIN_DATA_FORMAT, version: PLUGIN_DATA_FORMAT_VERSION, plugins: 'bad' },
      {
        format: PLUGIN_DATA_FORMAT,
        version: PLUGIN_DATA_FORMAT_VERSION,
        plugins: [{ id: 'Bad_ID', config: {}, storage: {} }],
      },
      {
        format: PLUGIN_DATA_FORMAT,
        version: PLUGIN_DATA_FORMAT_VERSION,
        plugins: [{ id: 'host', config: {}, storage: {} }],
      },
      {
        format: PLUGIN_DATA_FORMAT,
        version: PLUGIN_DATA_FORMAT_VERSION,
        plugins: [{ id: 'ui', config: {}, storage: {} }],
      },
      {
        format: PLUGIN_DATA_FORMAT,
        version: PLUGIN_DATA_FORMAT_VERSION,
        plugins: [{ id: 'alpha', config: [], storage: {} }],
      },
      {
        format: PLUGIN_DATA_FORMAT,
        version: PLUGIN_DATA_FORMAT_VERSION,
        plugins: [{ id: 'alpha', config: {}, storage: { config: { opacity: 0.9 } } }],
      },
      {
        format: PLUGIN_DATA_FORMAT,
        version: PLUGIN_DATA_FORMAT_VERSION,
        plugins: [
          { id: 'alpha', config: {}, storage: {} },
          { id: 'alpha', config: {}, storage: {} },
        ],
      },
    ]

    for (const payload of invalidPayloads) {
      const res = importPluginData(pm, payload)
      expect(res.ok).toBe(false)
      expect(res.errors.length).toBeGreaterThan(0)
      expect(res.stats.pluginsApplied).toBe(0)
    }
    expect(plugin.getConfig('opacity')).toBe(0.35)
    expect(plugin.sandbox.storage.get('config')).toBeUndefined()

    const validation = validatePluginDataPackage({ format: PLUGIN_DATA_FORMAT, version: 1, plugins: [] })
    expect(validation.ok).toBe(true)
  })

  it('拒绝保留键（__proto__ / constructor / prototype），防止原型污染', () => {
    const plugin = new ConfigurablePlugin('alpha')
    pm.register(plugin)

    const polluted = JSON.parse(
      '{"format":"qy-plugin-data","version":1,"plugins":[{"id":"alpha",' +
      '"config":{"__proto__":{"polluted":true}},"storage":{"constructor":{"x":1},"safe":1}}]}',
    ) as unknown
    const res = importPluginData(pm, polluted)

    expect(res.ok).toBe(false)
    expect(res.errors.some((message) => message.includes('__proto__'))).toBe(true)
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined()
    // 整包拒绝：合法的配置键也不写入
    expect(plugin.getConfig('opacity')).toBe(0.35)
    expect(plugin.sandbox.storage.get('safe')).toBeUndefined()
  })

  it('配置值嵌套过深 / 非 JSON 类型被拒绝', () => {
    const deep: Record<string, unknown> = {}
    let cursor = deep
    for (let i = 0; i < 25; i++) {
      const next: Record<string, unknown> = {}
      cursor.next = next
      cursor = next
    }
    const res = importPluginData(pm, {
      format: PLUGIN_DATA_FORMAT,
      version: PLUGIN_DATA_FORMAT_VERSION,
      plugins: [{ id: 'alpha', config: {}, storage: { deep } }],
    })
    expect(res.ok).toBe(false)
    expect(res.errors.some((message) => message.includes('嵌套层级过深'))).toBe(true)
  })

  it('核心统计存储随插件数据导出导入，并同步核心统计服务内存态', () => {
    pm.register(new StatsPlugin())
    localStorage.setItem('plugin:stats.stats', JSON.stringify({
      totalPlays: 3,
      totalTime: 300,
      songs: [],
      artists: [],
      mostPlayed: null,
      lastPlayed: null,
    }))

    const pkg = buildPluginDataPackage(pm)
    const entry = pkg.plugins.find((item) => item.id === 'stats')!
    expect(entry.config).toEqual({})
    expect((entry.storage.stats as { totalPlays: number }).totalPlays).toBe(3)

    // 模拟本机统计被改写成另一份并载入内存
    localStorage.setItem('plugin:stats.stats', JSON.stringify({
      totalPlays: 9,
      totalTime: 900,
      songs: [],
      artists: [],
      mostPlayed: null,
      lastPlayed: null,
    }))
    reloadPlayStatsFromStorage()
    expect(getPlayStats().totalPlays).toBe(9)

    const res = importPluginData(pm, pkg)
    expect(res.ok).toBe(true)
    expect(res.stats.storageKeysApplied).toBe(1)
    expect(getPlayStats().totalPlays).toBe(3)
  })

  it('统计直写同步存储索引：先导出建立空索引后写入统计，再次导出仍包含统计', () => {
    pm.register(new StatsPlugin())
    // 1) 先导出一次：plugin:stats. 索引以空集合建立
    const first = buildPluginDataPackage(pm)
    expect(first.plugins.find((item) => item.id === 'stats')?.storage).toEqual({})

    // 2) 核心统计服务直写 localStorage（绕过 PluginStorage）
    resetPlayStats()

    // 3) 再次导出：统计键必须已登记进索引，不能被漏掉
    const second = buildPluginDataPackage(pm)
    const entry = second.plugins.find((item) => item.id === 'stats')!
    expect(entry.storage.stats).toBeDefined()
    expect((entry.storage.stats as { totalPlays: number }).totalPlays).toBe(0)
  })
})
