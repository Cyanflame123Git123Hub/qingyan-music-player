/**
 * 插件 UI 联动回归守护（C3 / C4 / C5 / C7）
 *
 * 静态校验设置页插件面板 / 背景层 / 统计面板确实接线到最新插件机制：
 * - C3：configSchema 驱动配置表单 + updatePluginConfig；数值输入经 PluginNumberField 失焦/回车提交
 * - C4：移除（二次确认）与重新安装内置插件入口
 * - C5：插件数量 / 启用 / 未启用 / 异常汇总
 * - C7：UI 面板订阅核心统计版本；VisualizerBackground 消费 PLUGIN_CONFIG_CHANGED 事件且同值去重
 *
 * 真实 DOM 交互测试见 tests/unit/pluginSettingsPanel.test.ts。
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const read = (...parts: string[]) => readFileSync(resolve(process.cwd(), ...parts), 'utf-8')

describe('插件设置面板联动（C3 / C4 / C5）', () => {
  const panelSrc = read('src/renderer/components/views/PluginSettingsPanel.tsx')
  const settingsSrc = read('src/renderer/components/views/SettingsView.tsx')

  it('SettingsView 通过独立组件挂载插件面板', () => {
    expect(settingsSrc).toContain("import { PluginSettingsPanel } from './PluginSettingsPanel'")
    expect(settingsSrc).toContain('content: <PluginSettingsPanel />')
  })

  it('C3：按 configSchema 渲染配置项并调用 updatePluginConfig', () => {
    for (const token of [
      'schemaEntries', 'p.configSchema', 'p.config[key]', 'plugin-cfg-',
      'PluginNumberField', 'updatePluginConfig', 'min={schema.min}', 'max={schema.max}',
    ]) {
      expect(panelSrc).toContain(token)
    }
  })

  it('C4：提供二次确认的移除入口与已移除内置插件的重新安装入口', () => {
    for (const token of [
      'pluginConfirmRemove', '确认移除', 'handleUninstallPlugin', 'pm.uninstall',
      'removedBuiltins', 'getBuiltinPluginsInfo', 'handleInstallBuiltin', 'installBuiltinPlugin', '重新安装',
    ]) {
      expect(panelSrc).toContain(token)
    }
  })

  it('C5：展示插件总数 / 已启用 / 未启用 / 异常汇总', () => {
    for (const token of ['pluginHealth', 'pm.getHealth()', '共 {pluginHealth.total} 个插件', '已启用 {pluginHealth.enabled}', '未启用 {pluginDisabledCount}', '异常 {pluginHealth.error}']) {
      expect(panelSrc).toContain(token)
    }
  })

  it('插件开关显示未启用 / 已停用中间态', () => {
    expect(panelSrc).toContain("p.status === PluginStatus.DISABLED ? '已停用' : '未启用'")
  })
})

describe('事件总线与核心统计的 UI 消费（C7）', () => {
  it('VisualizerBackground 订阅插件启停与 PLUGIN_CONFIG_CHANGED 事件，并对同值配置去重', () => {
    const src = read('src/renderer/components/VisualizerBackground.tsx')
    expect(src).toContain('usePluginEvent(SystemEvent.PLUGIN_CONFIG_CHANGED')
    expect(src).toContain('isEnabled(PLUGIN_ID)')
    expect(src).toContain('onStateChange(sync)')
    // 双重通知到达时按全字段浅比较复用旧对象引用，React 跳过第二次真实重渲染
    expect(src).toContain('for (const key of nextKeys)')
    expect(src).toContain('if (prev[key] !== next[key]) return next')
    expect(src).not.toContain('prev.opacity === next.opacity')
  })

  it('usePluginEvent 以 ui 身份订阅并在卸载时退订', () => {
    const src = read('src/renderer/hooks/usePluginEvent.ts')
    expect(src).toContain("pm.subscribe('ui', event, listener)")
    expect(src).toContain("pm.unsubscribe('ui', event, listener)")
  })

  it('usePlayStatsVersion 使用 useSyncExternalStore 订阅核心统计版本', () => {
    const src = read('src/renderer/hooks/usePlayStatsVersion.ts')
    expect(src).toContain('useSyncExternalStore(subscribePlayStats, getPlayStatsVersion, getPlayStatsVersion)')
  })

  it('播放页 / 个人中心 / 艺人中心 / 歌曲详情均订阅统计版本实时刷新', () => {
    for (const file of ['PlayerView.tsx', 'ProfileView.tsx', 'ArtistCenterView.tsx', 'SongDetailPanel.tsx', 'SongDetailView.tsx']) {
      const src = read('src/renderer/components/views', file)
      expect(src, `${file} 未订阅播放统计变化`).toContain('usePlayStatsVersion')
    }
    // 艺人中心汇总需把版本号放进入 useMemo 依赖
    expect(read('src/renderer/components/views/ArtistCenterView.tsx')).toContain('playStatsVersion])')
  })
})
