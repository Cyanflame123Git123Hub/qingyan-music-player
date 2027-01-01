/**
 * E0.1 · MPV Helper Process 骨架单测
 *
 * 用虚拟传输 + 虚拟子进程驱动完整 IPC 协议，不依赖本机 mpv 二进制。
 * 覆盖：JSON 行分帧、请求/响应配对、事件分发、白名单校验、影子状态、
 * 播放控制、崩溃自愈与优雅停止。
 */

import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'events'
import { MpvIpcClient, type IpcTransport, type MpvIpcEvent } from '@main/mpv/MpvIpcClient'
import { MpvController, audioOutputDrivers, parseAudioDeviceList, resolveMpvBinary, type MpvAudioOutputOptions } from '@main/mpv/MpvController'

class FakeTransport implements IpcTransport {
  written: string[] = []
  closed = false
  /** 默认自动成功应答命令，模拟正常工作的 mpv */
  autoReply = true
  private dataListeners = new Set<(chunk: string) => void>()
  private closeListeners = new Set<() => void>()
  private errorListeners = new Set<(err: Error) => void>()

  ready(): Promise<void> {
    return Promise.resolve()
  }

  write(chunk: string): void {
    this.written.push(chunk)
    if (!this.autoReply) return
    const msg = JSON.parse(chunk) as { command: unknown[]; request_id: number }
    const prop = String(msg.command[1] ?? '')
    const value = prop === 'pause' ? true : prop === 'volume' ? 80 : prop === 'mute' ? false : 0
    queueMicrotask(() => {
      if (this.closed) return
      // 真实 mpv：observe_property 订阅后会立即回放一次当前属性值（默认 volume=100 / mute=false）
      if (msg.command[0] === 'observe_property') {
        const name = String(msg.command[2])
        const initial: Record<string, unknown> = {
          'time-pos': 0, duration: 0, pause: false, volume: 100, mute: false, path: '', 'core-idle': true,
        }
        if (name in initial) this.pushLine({ event: 'property-change', name, data: initial[name] })
      }
      this.pushLine({
        error: 'success',
        request_id: msg.request_id,
        data: msg.command[0] === 'get_property' ? value : null,
      })
      // 真实 mpv 在 loadfile 成功后先回命令应答，再异步发 file-loaded 事件
      if (msg.command[0] === 'loadfile') {
        this.pushLine({ event: 'file-loaded' })
      }
    })
  }

  onData(listener: (chunk: string) => void): () => void {
    this.dataListeners.add(listener)
    return () => this.dataListeners.delete(listener)
  }

  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  onError(listener: (err: Error) => void): () => void {
    this.errorListeners.add(listener)
    return () => this.errorListeners.delete(listener)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.closeListeners.forEach((l) => l())
  }

  /** 模拟 mpv 发来的一行 JSON（splitAt > 0 时切分成两块，验证分帧） */
  pushLine(payload: unknown, splitAt = -1): void {
    const line = JSON.stringify(payload) + '\n'
    const chunks = splitAt > 0 ? [line.slice(0, splitAt), line.slice(splitAt)] : [line]
    for (const chunk of chunks) this.dataListeners.forEach((l) => l(chunk))
  }
}

class FakeChild extends EventEmitter {
  exitCode: number | null = null
  killed = false
  stderr = new EventEmitter()
  kill(): boolean {
    this.killed = true
    this.exitCode = 1
    this.emit('exit', 1, 'SIGTERM')
    return true
  }
}

type SpawnFn = typeof import('child_process').spawn

function createHarness(
  options: {
    allowed?: (p: string) => boolean
    audioOutput?: MpvAudioOutputOptions
    listDevices?: (driver: string) => string
    probeDrivers?: string[]
    autoReply?: boolean
  } = {},
) {
  const transports: FakeTransport[] = []
  const children: FakeChild[] = []
  const spawn = vi.fn((_binary: string, _args: string[]) => {
    const child = new FakeChild()
    children.push(child)
    return child as unknown as ReturnType<SpawnFn>
  })
  const ipcFactory = vi.fn(() => {
    const t = new FakeTransport()
    t.autoReply = options.autoReply ?? true
    transports.push(t)
    return t
  })
  const controller = new MpvController({
    binaryPath: 'mpv-stub',
    audioOutput: options.audioOutput,
    listDevices: options.listDevices,
    probeDrivers: options.probeDrivers,
    spawn: spawn as unknown as SpawnFn,
    ipcFactory,
    isPathAllowed: options.allowed ?? ((p) => p.startsWith('/allowed')),
    maxRestarts: 2,
    restartDelayMs: 5,
  })
  return { controller, transports, children, spawn }
}

describe('MpvIpcClient（JSON IPC 协议）', () => {
  it('按行分帧并配对命令响应，跨块 JSON 也能正确解析', async () => {
    const t = new FakeTransport()
    t.autoReply = false
    const client = new MpvIpcClient(() => t)
    client.attach(t)
    const promise = client.command(['get_property', 'time-pos'])
    const parsed = JSON.parse(t.written[0]) as { command: string[]; request_id: number }
    expect(parsed.command).toEqual(['get_property', 'time-pos'])
    t.pushLine({ error: 'success', request_id: parsed.request_id, data: 12.5 }, 7)
    await expect(promise).resolves.toBe(12.5)
    client.close()
  })

  it('命令失败与连接断开均正确拒绝，事件订阅者异常被隔离', async () => {
    const t = new FakeTransport()
    t.autoReply = false
    const client = new MpvIpcClient(() => t)
    client.attach(t)
    const events: MpvIpcEvent[] = []
    client.onEvent(() => {
      throw new Error('subscriber boom')
    })
    client.onEvent((e) => events.push(e))

    const failed = client.command(['loadfile', '/allowed/a.mp3'])
    const req = JSON.parse(t.written[0]) as { request_id: number }
    t.pushLine({ error: 'loading failed', request_id: req.request_id })
    await expect(failed).rejects.toThrow('loading failed')

    t.pushLine({ event: 'property-change', name: 'pause', data: false })
    expect(events).toHaveLength(1)
    expect(events[0].name).toBe('pause')

    const pending = client.command(['seek', 10, 'absolute'])
    t.close()
    await expect(pending).rejects.toThrow('连接已断开')
  })
})

describe('MpvController（E0.1 骨架）', () => {
  it('启动官方 mpv 并带 --input-ipc-server，订阅属性并同步影子状态', async () => {
    const h = createHarness()
    await h.controller.start()
    const t = h.transports[0]
    expect(h.spawn).toHaveBeenCalledWith('mpv-stub', expect.arrayContaining([
      '--no-config',
      '--idle=yes',
      expect.stringMatching(/^--input-ipc-server=/),
    ]), expect.any(Object))
    expect(h.controller.getState().connected).toBe(true)
    expect(h.controller.getState().isPlaying).toBe(false)
    expect(h.controller.getState().mediaLoaded).toBe(false)
    expect(h.controller.getState().volume).toBeCloseTo(0.8)

    t.pushLine({ event: 'property-change', name: 'time-pos', data: 42 })
    t.pushLine({ event: 'property-change', name: 'pause', data: false })
    t.pushLine({ event: 'property-change', name: 'duration', data: 180 })
    expect(h.controller.getState().currentTime).toBe(42)
    // 空闲态（未 file-loaded）即使 pause=false 也不能视为播放中
    expect(h.controller.getState().isPlaying).toBe(false)
    expect(h.controller.getState().duration).toBe(180)
    t.pushLine({ event: 'file-loaded' })
    expect(h.controller.getState().mediaLoaded).toBe(true)
    expect(h.controller.getState().isPlaying).toBe(true)
    await h.controller.stop()
  })

  it('observeProperties 超时后保持属性事件守卫，并在同步任务结束后重放期望音量/静音', async () => {
    vi.useFakeTimers()
    try {
      const h = createHarness({ autoReply: false })
      const startPromise = h.controller.start()
      await vi.advanceTimersByTimeAsync(3000)
      await startPromise
      const t = h.transports[0]

      // 超时后、同步任务仍挂起期间：mpv 晚到的初始属性回放不得覆盖影子状态
      t.pushLine({ event: 'property-change', name: 'volume', data: 100 })
      expect(h.controller.getState().volume).toBeCloseTo(0.8)

      // 允许后续命令自动应答；反复推进 2s + 微任务轮转，直到循环内所有在途
      // observe_property 命令完成、代码收敛到 547 行 observeExpired 早退分支并执行重放
      t.autoReply = true
      for (let i = 0; i < 20; i++) {
        await vi.advanceTimersByTimeAsync(2000)
        await vi.advanceTimersByTimeAsync(0)
        const cmds = t.written
          .map((s) => JSON.parse(s) as { command: unknown[] })
          .map((m) => m.command)
        if (cmds.some((c) => Array.isArray(c) && c[0] === 'set_property' && c[1] === 'volume')) break
      }

      // 同步任务收敛后：期望音量/静音必须被重放到 mpv（即使超时也执行）
      const commands = t.written
        .map((s) => JSON.parse(s) as { command: unknown[] })
        .map((m) => m.command)
      expect(commands).toContainEqual(['set_property', 'volume', 80])
      expect(commands).toContainEqual(['set_property', 'mute', false])

      // 同步任务已结束：后续真实属性事件应正常生效
      t.pushLine({ event: 'property-change', name: 'volume', data: 50 })
      expect(h.controller.getState().volume).toBeCloseTo(0.5)

      const stopPromise = h.controller.stop()
      await vi.advanceTimersByTimeAsync(0)
      h.children[0].emit('exit', 0, null)
      await stopPromise
    } finally {
      vi.useRealTimers()
    }
  })

  it('拒绝未授权路径，授权路径 load 成功并更新影子状态', async () => {
    const h = createHarness()
    await h.controller.start()
    const t = h.transports[0]
    const errors: string[] = []
    h.controller.onError((m) => errors.push(m))
    expect(await h.controller.load('/etc/passwd')).toBe(false)
    expect(errors.some((e) => e.includes('拒绝加载未授权路径'))).toBe(true)
    expect(t.written.some((w) => w.includes('loadfile'))).toBe(false)

    expect(await h.controller.load('/allowed/song.flac')).toBe(true)
    expect(h.controller.getState().path).toBe('/allowed/song.flac')
    expect(h.controller.getState().isPlaying).toBe(true)
    await h.controller.stop()
  })

  it('播放控制命令与 end-file 事件驱动状态上报', async () => {
    const h = createHarness()
    await h.controller.start()
    const t = h.transports[0]
    expect(await h.controller.load('/allowed/a.mp3')).toBe(true)
    const onEnded = vi.fn()
    h.controller.onEnded(onEnded)
    t.pushLine({ event: 'property-change', name: 'duration', data: 120 })

    await h.controller.pause()
    expect(h.controller.getState().isPlaying).toBe(false)
    expect(t.written.some((w) => JSON.parse(w).command[0] === 'set_property')).toBe(true)
    await h.controller.play()
    expect(h.controller.getState().isPlaying).toBe(true)
    expect(await h.controller.seek(30)).toBe(30)
    expect(await h.controller.setVolume(0.5)).toBeCloseTo(0.5)
    expect(await h.controller.toggleMute()).toBe(true)
    expect(h.controller.getState().isMuted).toBe(true)

    // 切歌 replace 产生的 end-file 不得误触发播放结束（否则 store 自动续播跳歌）
    t.pushLine({ event: 'end-file', reason: 'replace' })
    expect(onEnded).not.toHaveBeenCalled()
    t.pushLine({ event: 'end-file', reason: 'eof' })
    expect(onEnded).toHaveBeenCalledWith('/allowed/a.mp3')
    expect(h.controller.getState().isPlaying).toBe(false)
    await h.controller.stop()
  })

  it('mpv 非预期退出时自动重启并恢复上次曲目与进度，stop 不触发自愈', async () => {
    const h = createHarness()
    await h.controller.start()
    const t1 = h.transports[0]
    await h.controller.load('/allowed/resume.mp3')
    t1.pushLine({ event: 'property-change', name: 'time-pos', data: 17 })
    expect(h.controller.getState().currentTime).toBe(17)

    h.children[0].emit('exit', 1, 'SIGKILL')
    await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(2))
    const t2 = h.transports[1]
    await vi.waitFor(() => expect(t2.written.some((w) => w.includes('resume.mp3'))).toBe(true))
    await vi.waitFor(() => expect(h.controller.getState().connected).toBe(true))

    await h.controller.stop()
    const spawnCount = h.spawn.mock.calls.length
    await new Promise((r) => setTimeout(r, 30))
    expect(h.spawn).toHaveBeenCalledTimes(spawnCount)
  })

  it('未连接时设置的音量/静音在启动后按期望值重放，不被 mpv 初始属性（volume=100）覆盖', async () => {
    const h = createHarness()
    await h.controller.setVolume(0.35)
    await h.controller.toggleMute()
    await h.controller.start()
    const s = h.controller.getState()
    expect(s.volume).toBeCloseTo(0.35)
    expect(s.isMuted).toBe(true)
    const commands = h.transports[0].written.map((w) => (JSON.parse(w) as { command: unknown[] }).command)
    const volumeSet = commands.filter((c) => c[0] === 'set_property' && c[1] === 'volume')
    const muteSet = commands.filter((c) => c[0] === 'set_property' && c[1] === 'mute')
    expect(volumeSet.some((c) => c[2] === 35)).toBe(true)
    expect(muteSet.some((c) => c[2] === true)).toBe(true)
    await h.controller.stop()
  })

  it('stop 后引擎空闲：play 自动按上次曲目重载再播放，不产生幽灵播放态', async () => {
    const h = createHarness()
    await h.controller.start()
    expect(await h.controller.load('/allowed/a.mp3')).toBe(true)
    expect(h.controller.getState().mediaLoaded).toBe(true)

    const stopPromise = h.controller.stop()
    setTimeout(() => h.children[0].emit('exit', 0, null), 10)
    await stopPromise
    expect(h.controller.getState()).toMatchObject({
      connected: false, mediaLoaded: false, isPlaying: false, path: null,
    })

    await h.controller.play()
    expect(h.spawn).toHaveBeenCalledTimes(2)
    const s = h.controller.getState()
    expect(s.connected).toBe(true)
    expect(s.mediaLoaded).toBe(true)
    expect(s.isPlaying).toBe(true)
    expect(s.path).toBe('/allowed/a.mp3')
    const t2 = h.transports[1]
    expect(t2.written.some((w) => w.includes('a.mp3'))).toBe(true)
    await h.controller.stop()
  })

  it('从未加载过媒体时 play 抛出明确错误，不置幽灵播放态', async () => {
    const h = createHarness()
    await h.controller.start()
    await expect(h.controller.play()).rejects.toThrow('没有已加载的音频')
    expect(h.controller.getState().isPlaying).toBe(false)
    const stopPromise = h.controller.stop()
    setTimeout(() => h.children[0].emit('exit', 0, null), 10)
    await stopPromise
  })

  it('崩溃自愈重载曲目后把进度 seek 回原位置', async () => {
    const h = createHarness()
    await h.controller.start()
    await h.controller.load('/allowed/resume.mp3')
    const t1 = h.transports[0]
    t1.pushLine({ event: 'property-change', name: 'time-pos', data: 17 })
    h.children[0].emit('exit', 1, 'SIGKILL')
    await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(2))
    const t2 = h.transports[1]
    await vi.waitFor(() => {
      const commands = t2.written.map((w) => (JSON.parse(w) as { command: unknown[] }).command)
      expect(commands.some((c) => c[0] === 'seek' && c[1] === 17)).toBe(true)
    })
    const stopPromise = h.controller.stop()
    setTimeout(() => h.children[1]?.emit('exit', 0, null), 10)
    await stopPromise
  })
})

describe('E0.2 · 音频输出与真旁路', () => {
  it('audioOutput 透传启动参数（WASAPI 独占、设备、采样率）', async () => {
    const h = createHarness({
      audioOutput: {
        ao: 'wasapi',
        exclusive: true,
        device: 'wasapi/xxx',
        format: 's24',
        samplerate: 96000,
      },
    })
    await h.controller.start()
    const args = h.spawn.mock.calls[0][1]
    expect(args).toContain('--ao=wasapi')
    expect(args).toContain('--audio-exclusive=yes')
    expect(args).toContain('--audio-device=wasapi/xxx')
    expect(args).toContain('--audio-format=s24')
    expect(args).toContain('--audio-samplerate=96000')
    await h.controller.stop()
  })

  it('setAudioFilter 设置 lavfi 图，传 null 清空 af 实现真旁路', async () => {
    const h = createHarness()
    await h.controller.start()
    const t = h.transports[0]
    await h.controller.setAudioFilter('equalizer=f=1000:width_type=o:width=1:gain=3')
    await h.controller.setAudioFilter(null)
    const writes = t.written
      .map((s) => JSON.parse(s) as { command: unknown[] })
      .filter((m) => m.command[0] === 'set_property' && m.command[1] === 'af')
    expect(writes).toHaveLength(2)
    expect(writes[0].command[2]).toBe('lavfi=[equalizer=f=1000:width_type=o:width=1:gain=3]')
    expect(writes[1].command[2]).toEqual([])
    await h.controller.stop()
  })
})

describe('MpvController 音质输出（E2.1）', () => {
  it('解析 mpv --audio-device=help 输出，保留含括号的设备名并去重', () => {
    const output = [
      'List of detected audio devices:',
      "  'auto' (Autoselect device)",
      "  'wasapi/{841241fd-32da-46e7-a29c-c4f7c3465603}' (耳机 (HONOR Earbuds A Pro))",
      "  'openal' (Default (openal))",
      "  'auto' (Autoselect device)",
    ].join('\n')
    expect(parseAudioDeviceList(output)).toEqual([
      { id: 'auto', name: 'Autoselect device' },
      { id: 'wasapi/{841241fd-32da-46e7-a29c-c4f7c3465603}', name: '耳机 (HONOR Earbuds A Pro)' },
      { id: 'openal', name: 'Default (openal)' },
    ])
  })

  it('setAudioOutput 更新参数并在下次启动时透传，listAudioDevices 返回探测结果', async () => {
    const h = createHarness({
      listDevices: () => "  'auto' (Autoselect device)\n  'wasapi/{dev}' (耳机)\n",
    })
    expect(h.controller.listAudioDevices()).toEqual([
      { id: 'auto', name: 'Autoselect device' },
      { id: 'wasapi/{dev}', name: '耳机' },
    ])
    await h.controller.start()
    await h.controller.setAudioOutput({ ao: 'wasapi', exclusive: true, device: 'wasapi/{dev}', format: 's24', samplerate: 48000 })
    // 加速优雅退出
    h.children[0].emit('exit', 0, null)
    await h.controller.start()
    const args = h.spawn.mock.calls[1][1] as string[]
    expect(args).toContain('--ao=wasapi')
    expect(args).toContain('--audio-exclusive=yes')
    expect(args).toContain('--audio-device=wasapi/{dev}')
    expect(args).toContain('--audio-format=s24')
    expect(args).toContain('--audio-samplerate=48000')
    await h.controller.stop()
  })

  it('切换输出参数后自动重载原曲目并恢复进度（避免切换设备后卡停）', async () => {
    const h = createHarness()
    await h.controller.start()
    const t = h.transports[0]
    expect(await h.controller.load('/allowed/a.mp3')).toBe(true)
    t.pushLine({ event: 'property-change', name: 'duration', data: 180 })
    t.pushLine({ event: 'property-change', name: 'time-pos', data: 42 })
    expect(h.controller.getState().isPlaying).toBe(true)

    const pending = h.controller.setAudioOutput({ ao: 'wasapi', device: 'wasapi/{dev}' })
    // FakeChild 不会自行响应 quit：提前模拟退出，加速 stop() 的优雅退出等待
    setTimeout(() => h.children[0].emit('exit', 0, null), 5)
    await pending

    // 重启一次并按新参数启动
    expect(h.spawn).toHaveBeenCalledTimes(2)
    expect(h.spawn.mock.calls[1][1] as string[]).toContain('--audio-device=wasapi/{dev}')
    // 原曲目自动重载并 seek 回原进度（不恢复则界面「正在播放」但无声）
    const writes = h.transports[1].written.map((s) => JSON.parse(s) as { command: unknown[] })
    expect(writes.find((w) => w.command[0] === 'loadfile')?.command[1]).toBe('/allowed/a.mp3')
    expect(writes.find((w) => w.command[0] === 'seek')?.command[1]).toBe(42)
    await h.controller.stop()
  })

  it('WASAPI 独占被设备拒绝时自动回退共享模式并广播提示', async () => {
    const errors: string[] = []
    const h = createHarness({ audioOutput: { ao: 'wasapi', exclusive: true } })
    h.controller.onError((msg) => errors.push(msg))
    await h.controller.start()
    expect(h.spawn.mock.calls[0][1]).toContain('--audio-exclusive=yes')
    h.children[0].stderr.emit('data', '[ao/wasapi] AUDCLNT_E_UNSUPPORTED_FORMAT')
    // 等 stop() 注册 exit 监听后加速优雅退出，再等待回退重启完成
    await new Promise((r) => setTimeout(r, 10))
    h.children[0].emit('exit', 0, null)
    await new Promise((r) => setTimeout(r, 30))
    expect(errors.some((m) => m.includes('已自动回退共享模式'))).toBe(true)
    expect(h.controller.getAudioOutput().exclusive).toBe(false)
    const lastArgs = h.spawn.mock.calls[h.spawn.mock.calls.length - 1][1] as string[]
    expect(lastArgs).not.toContain('--audio-exclusive=yes')
    await h.controller.stop()
  })
})

describe('F2 · 跨平台输出设备探测', () => {
  it('按平台选择探测驱动：Windows=WASAPI、macOS=CoreAudio、Linux=PipeWire→ALSA', () => {
    expect(audioOutputDrivers('win32')).toEqual(['wasapi'])
    expect(audioOutputDrivers('darwin')).toEqual(['coreaudio'])
    expect(audioOutputDrivers('linux')).toEqual(['pipewire', 'alsa'])
    expect(audioOutputDrivers('freebsd')).toEqual(['auto'])
  })

  it('按驱动依次探测，首个有设备的结果胜出（Linux 无 PipeWire 时回落 ALSA）', () => {
    const probed: string[] = []
    const h = createHarness({
      probeDrivers: ['pipewire', 'alsa'],
      listDevices: (driver) => {
        probed.push(driver)
        if (driver !== 'alsa') throw new Error('ao not available')
        return "  'auto' (Autoselect device)\n  'alsa/default' (默认声卡)\n"
      },
    })
    expect(h.controller.listAudioDevices()).toEqual([
      { id: 'auto', name: 'Autoselect device' },
      { id: 'alsa/default', name: '默认声卡' },
    ])
    expect(probed).toEqual(['pipewire', 'alsa'])
  })

  it('全部驱动拿不到设备时返回空列表（设置页据此给明确文案）', () => {
    const h = createHarness({
      probeDrivers: ['coreaudio'],
      listDevices: () => '',
    })
    expect(h.controller.listAudioDevices()).toEqual([])
  })
})

describe('resolveMpvBinary', () => {
  it('显式路径与 MPV_BINARY 环境变量优先于默认发现', () => {
    expect(resolveMpvBinary('custom-mpv')).toBe('custom-mpv')
    const prev = process.env.MPV_BINARY
    process.env.MPV_BINARY = 'env-mpv'
    try {
      expect(resolveMpvBinary()).toBe('env-mpv')
      expect(resolveMpvBinary('override')).toBe('override')
    } finally {
      if (prev === undefined) delete process.env.MPV_BINARY
      else process.env.MPV_BINARY = prev
    }
  })
})

describe('MpvController 跨淡出音量包络', () => {
  /** 收集已发送的 set_property volume 命令值 */
  function volumeCommands(t: FakeTransport): number[] {
    return t.written
      .map((s) => JSON.parse(s) as { command: unknown[] })
      .filter((m) => m.command[0] === 'set_property' && m.command[1] === 'volume')
      .map((m) => m.command[2] as number)
  }

  it('setFadeVolume 按比例缩放期望音量，不改影子状态与 desiredVolume', async () => {
    const h = createHarness()
    await h.controller.load('/allowed/a.mp3')
    await h.controller.setVolume(0.7)
    expect(h.controller.getState().volume).toBe(0.7)

    const t = h.transports[h.transports.length - 1]
    await h.controller.setFadeVolume(0.5)
    expect(volumeCommands(t).slice(-1)).toEqual([35]) // 0.7 × 0.5
    // 包络只写 mpv volume 属性：影子状态保持用户期望值（UI 音量条不抖动）
    expect(h.controller.getState().volume).toBe(0.7)

    // factor=1 结束包络：恢复满音量（0.7 × 1 = 70）
    await h.controller.setFadeVolume(1)
    expect(volumeCommands(t).slice(-1)).toEqual([70])
    expect(h.controller.getState().volume).toBe(0.7)
    await h.controller.stop()
  })

  it('包络进行中抑制 mpv volume 属性广播，结束后恢复回写', async () => {
    const h = createHarness()
    await h.controller.load('/allowed/a.mp3')
    await h.controller.setVolume(0.7)
    const t = h.transports[h.transports.length - 1]

    await h.controller.setFadeVolume(0.4)
    t.pushLine({ event: 'property-change', name: 'volume', data: 40 })
    expect(h.controller.getState().volume).toBe(0.7) // 抑制中

    await h.controller.setFadeVolume(1)
    t.pushLine({ event: 'property-change', name: 'volume', data: 90 })
    expect(h.controller.getState().volume).toBe(0.9) // 解除后回写
    await h.controller.stop()
  })

  it('factor 夹紧 0~1；未连接时静默忽略', async () => {
    const h = createHarness()
    // 未连接：不发任何命令
    await h.controller.setFadeVolume(0.5)
    expect(h.transports.flatMap((t) => volumeCommands(t))).toEqual([])

    await h.controller.load('/allowed/a.mp3')
    await h.controller.setVolume(0.7)
    const t = h.transports[h.transports.length - 1]
    await h.controller.setFadeVolume(2)
    expect(volumeCommands(t).slice(-1)).toEqual([70])
    await h.controller.setFadeVolume(-1)
    expect(volumeCommands(t).slice(-1)).toEqual([0])
    await h.controller.stop()
  })

  it('启动参数显式声明 --gapless-audio=weak（播放连续性语义预留）', async () => {
    const h = createHarness()
    await h.controller.start()
    expect(h.spawn.mock.calls[0][1]).toContain('--gapless-audio=weak')
    await h.controller.stop()
  })
})
