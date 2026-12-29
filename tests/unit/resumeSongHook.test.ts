/**
 * resumeOnSongLoaded - 自动续播 hook 动态绑定回归测试
 *
 * 背景：bootstrap 曾一次性捕获 resume 插件实例，导致：
 * - 设置页移除「断点续播」后旧实例仍被调用（内存中仍持有续播位置）；
 * - 启动时已移除 / 运行期重装的 resume 无法接入 hook（自动续播失效直到重启）。
 * 修复后 hook 无条件注册并在每次触发时动态查找当前启用实例。
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { PluginManager } from '@/plugins/PluginManager'
import { ResumePlugin } from '@/plugins/ResumePlugin'
import { createPluginContextFactory } from '@/plugins/PluginContext'
import { AudioService } from '@/services/AudioService'
import { resumeOnSongLoaded } from '@/hooks/useAppBootstrap'

const STORAGE_KEY = 'plugin_manager_state'
const RESUME_KEY = 'plugin:resume.resume'

describe('resumeOnSongLoaded 动态绑定当前 resume 实例', () => {
  let pm: PluginManager
  let seekCalls: Array<[string, number]>

  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY)
    localStorage.removeItem(RESUME_KEY)
    PluginManager['reset']()
    pm = PluginManager.getInstance()
    seekCalls = []
    pm.setContextFactory(createPluginContextFactory({
      audio: new AudioService(),
      seekTo: (songPath, position) => {
        seekCalls.push([songPath, position])
        return true
      },
      pluginManager: pm,
    }))
  })

  afterEach(async () => {
    await pm.destroy()
    PluginManager['reset']()
    localStorage.removeItem(STORAGE_KEY)
    localStorage.removeItem(RESUME_KEY)
  })

  it('卸载旧实例后不再调用；重装的新实例能立即接入 hook', async () => {
    const oldPlugin = new ResumePlugin()
    oldPlugin.sandbox.storage.set('resume', { songPath: '/old.mp3', position: 42, savedAt: 1 })
    pm.register(oldPlugin)
    await pm.enable('resume')

    await resumeOnSongLoaded(pm)
    expect(seekCalls).toEqual([['/old.mp3', 42]])

    seekCalls = []
    await pm.uninstall('resume')
    // 移除后：hook 不再触发旧实例；旧实例自身的内存态也已清理
    await resumeOnSongLoaded(pm)
    expect(seekCalls).toEqual([])
    await expect(oldPlugin.resumePlayback()).resolves.toBe(false)

    // 重新安装：新实例预置存档后 install（自动启用），hook 立即使用新实例
    const newPlugin = new ResumePlugin()
    newPlugin.sandbox.storage.set('resume', { songPath: '/new.mp3', position: 15, savedAt: 2 })
    const installed = await pm.install(newPlugin)
    expect(installed.ok).toBe(true)
    await resumeOnSongLoaded(pm)
    expect(seekCalls).toEqual([['/new.mp3', 15]])
  })

  it('启动时未安装或未启用 resume 时 hook 安全 no-op', async () => {
    await resumeOnSongLoaded(pm)
    expect(seekCalls).toEqual([])

    pm.register(new ResumePlugin())
    // 仅注册、未启用
    await resumeOnSongLoaded(pm)
    expect(seekCalls).toEqual([])
  })
})
