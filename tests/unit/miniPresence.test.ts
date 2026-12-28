/**
 * 迷你播放器让位规则单测（主界面优先）
 *
 * 规则：迷你窗口是「主界面的替身」而非平级第二窗口——
 * 1. 主界面成为前台（focus / show / restore）→ 自动收起迷你窗口，且广播可见状态
 * 2. 主界面让出前台（hide / minimize）→ 只恢复被自动收起的迷你窗口，用 showInactive 不抢焦点
 * 3. 用户手动关闭（hideMiniWindow）后，主界面最小化不得把它复活
 * 4. launch-prefs.miniAutoHideOnMain 关闭时回到并行双窗口行为
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const m = vi.hoisted(() => ({
  userData: '',
  windows: [] as unknown[],
}))

const runtimeSpies = vi.hoisted(() => ({
  log: vi.fn(),
  warn: vi.fn(),
  err: vi.fn(),
  safeSend: vi.fn(),
  startupLog: vi.fn(),
}))

vi.mock('electron', () => {
  class FakeBrowserWindow {
    options: Record<string, unknown>
    visible: boolean
    minimized = false
    focused = false
    destroyed = false
    bounds: { x: number; y: number; width: number; height: number }
    handlers = new Map<string, Array<() => void>>()
    webContents = {
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      send: vi.fn(),
      openDevTools: vi.fn(),
      isDestroyed: vi.fn(() => false),
      // R7：桌面背景窗口 createDesktopBackgroundWindow 会调用 webContents.setBackgroundThrottling(false)
      setBackgroundThrottling: vi.fn(),
    }
    hide = vi.fn(() => { this.visible = false })
    show = vi.fn(() => { this.visible = true; this.emit('show') })
    showInactive = vi.fn(() => { this.visible = true; this.emit('show') })
    // Windows 语义：对隐藏窗口 maximize() 会把它提前显出来（回归用例要拦住这条路径）
    maximize = vi.fn(() => { this.visible = true; this.emit('show') })
    isMaximized = vi.fn(() => false)
    focus = vi.fn()
    setTitle = vi.fn()
    setIcon = vi.fn()
    setBounds = vi.fn()
    setPosition = vi.fn()
    setAlwaysOnTop = vi.fn()
    setIgnoreMouseEvents = vi.fn()
    setFocusable = vi.fn()
    // 主窗口 loadURL 后等价于首帧绘制完成：触发 ready-to-show
    // （createMainWindow 现为 show:false + ready-to-show 显示，避免窗口先于内容出现的空窗）
    loadURL = vi.fn(() => { this.emit('ready-to-show') })

    constructor(options: Record<string, unknown> = {}) {
      this.options = options
      this.visible = options.show !== false
      this.bounds = {
        x: Number(options.x ?? 0),
        y: Number(options.y ?? 0),
        width: Number(options.width ?? 0),
        height: Number(options.height ?? 0),
      }
      m.windows.push(this)
    }

    on(event: string, fn: () => void): void {
      const list = this.handlers.get(event) ?? []
      list.push(fn)
      this.handlers.set(event, list)
    }

    once(event: string, fn: () => void): void {
      const wrapped = (): void => {
        const list = this.handlers.get(event) ?? []
        const idx = list.indexOf(wrapped)
        if (idx >= 0) list.splice(idx, 1)
        fn()
      }
      this.on(event, wrapped)
    }

    emit(event: string): void {
      // 复刻真实窗口语义：最小化/隐藏/聚焦都会改变状态查询结果
      if (event === 'minimize') this.minimized = true
      if (event === 'restore' || event === 'focus') this.minimized = false
      if (event === 'focus') this.focused = true
      if (event === 'blur') this.focused = false
      if (event === 'hide') this.visible = false
      if (event === 'show') this.visible = true
      // 拷贝后遍历：once 包装器会在回调内把自己从数组移除，直接遍历会漏掉后续监听器
      for (const fn of [...(this.handlers.get(event) ?? [])]) fn()
    }

    isVisible(): boolean { return this.visible }
    isDestroyed(): boolean { return this.destroyed }
    isMinimized(): boolean { return this.minimized }
    isFocused(): boolean { return this.focused }
    getPosition(): [number, number] { return [this.bounds.x, this.bounds.y] }
    getBounds(): { x: number; y: number; width: number; height: number } { return this.bounds }
    getSize(): [number, number] { return [this.bounds.width, this.bounds.height] }

    static getAllWindows(): unknown[] { return m.windows }
  }

  return {
    app: {
      getPath: vi.fn((name: string) => (name === 'userData' ? m.userData : m.userData)),
      getAppPath: vi.fn(() => 'C:\\app\\resources\\app.asar'),
    },
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
    },
  }
})

vi.mock('@main/runtime', () => ({
  MAIN_DIR: 'C:\\app\\main',
  getHTMLPath: (file: string) => `file:///app/${file}`,
  // 落空路径：createMainWindow 的 setIcon 走「图标不存在」分支，不依赖真实文件
  getTaskbarIconPath: () => 'C:\\app\\missing-icon.ico',
  isDev: () => false,
  log: runtimeSpies.log,
  warn: runtimeSpies.warn,
  err: runtimeSpies.err,
  safeSend: runtimeSpies.safeSend,
  startupLog: runtimeSpies.startupLog,
}))

vi.mock('@main/branding', () => ({
  getEffectiveAppName: () => '测试应用',
}))

import { createMainWindow, createMiniWindow, hideMiniWindow, toggleMiniWindow, syncMiniWithPlayback, createDesktopBackgroundWindow, showDesktopBackgroundWindow } from '@main/windows'
import { setLaunchPrefs } from '@main/launch-prefs'
import { state } from '@main/state'

type FakeWin = {
  visible: boolean
  emit: (event: string) => void
  hide: ReturnType<typeof vi.fn>
  show: ReturnType<typeof vi.fn>
  showInactive: ReturnType<typeof vi.fn>
  maximize: ReturnType<typeof vi.fn<() => void>>
  setIgnoreMouseEvents: ReturnType<typeof vi.fn>
}

beforeEach(() => {
  m.userData = mkdtempSync(join(tmpdir(), 'qy-mini-presence-'))
  m.windows.length = 0
  state.mainWindow = null
  state.miniWindow = null
  state.desktopBackgroundWindow = null
  state.trayIsPlaying = false
  runtimeSpies.safeSend.mockClear()
  setLaunchPrefs({ miniAutoHideOnMain: true })
})

afterEach(() => {
  rmSync(m.userData, { recursive: true, force: true })
})

describe('迷你播放器让位规则', () => {
  it('主界面获得焦点时自动收起迷你窗口，并广播可见状态', () => {
    const main = createMainWindow({ show: true }) as unknown as FakeWin
    const mini = createMiniWindow() as unknown as FakeWin
    expect(mini.visible).toBe(true)

    main.emit('focus')

    expect(mini.visible).toBe(false)
    expect(mini.hide).toHaveBeenCalledTimes(1)
    expect(runtimeSpies.safeSend).toHaveBeenCalledWith(expect.anything(), 'mini-window:visible', false)

    // 收尾：置为播放态再最小化，让恢复路径清掉模块级让位标记，避免污染后续用例
    state.trayIsPlaying = true
    main.emit('minimize')
  })

  it('主界面最小化时恢复被自动收起的迷你窗口，且不抢焦点', () => {
    state.trayIsPlaying = true
    const main = createMainWindow({ show: true }) as unknown as FakeWin
    const mini = createMiniWindow() as unknown as FakeWin

    main.emit('focus')
    expect(mini.visible).toBe(false)

    main.emit('minimize')
    expect(mini.visible).toBe(true)
    expect(mini.showInactive).toHaveBeenCalledTimes(1)
    // 恢复必须用 showInactive：用户刚最小化主界面，焦点应留在原应用
    expect(mini.show).not.toHaveBeenCalled()
  })

  it('主界面隐藏（关闭到托盘）时同样代班恢复', () => {
    state.trayIsPlaying = true
    const main = createMainWindow({ show: true }) as unknown as FakeWin
    const mini = createMiniWindow() as unknown as FakeWin

    main.emit('show')
    expect(mini.visible).toBe(false)

    main.emit('hide')
    expect(mini.visible).toBe(true)
    expect(mini.showInactive).toHaveBeenCalledTimes(1)
  })

  it('用户手动关闭迷你窗口后，主界面最小化不会把它复活', () => {
    const main = createMainWindow({ show: true }) as unknown as FakeWin
    const mini = createMiniWindow() as unknown as FakeWin

    hideMiniWindow()
    expect(mini.visible).toBe(false)

    main.emit('focus')
    main.emit('minimize')
    expect(mini.visible).toBe(false)
    expect(mini.showInactive).not.toHaveBeenCalled()
  })

  it('用户显式唤起（快捷键/侧边栏）后，不会被随后的主界面焦点立刻吞掉', () => {
    const main = createMainWindow({ show: true }) as unknown as FakeWin
    const mini = createMiniWindow() as unknown as FakeWin

    main.emit('focus')
    expect(mini.visible).toBe(false)

    // 主界面仍在前台时用户主动唤起迷你播放器：照常显示
    toggleMiniWindow()
    expect(mini.visible).toBe(true)

    // 主界面让出前台不产生「自动恢复」副作用（它本就没被自动收起）
    main.emit('minimize')
    expect(mini.showInactive).not.toHaveBeenCalled()

    // 下一次主界面获得焦点再收起，规则保持可预期
    main.emit('focus')
    expect(mini.visible).toBe(false)
    state.trayIsPlaying = true
    main.emit('minimize')
  })

  it('暂停中最小化不主动弹出，后台开始播放后才显示迷你窗口', () => {
    const main = createMainWindow({ show: true }) as unknown as FakeWin
    const mini = createMiniWindow() as unknown as FakeWin

    main.emit('focus')
    expect(mini.visible).toBe(false)

    // 暂停态：主界面最小化不打扰用户
    main.emit('minimize')
    expect(mini.visible).toBe(false)
    expect(mini.showInactive).not.toHaveBeenCalled()

    // 后台开始播放 → 主动显示（不抢焦点）
    state.trayIsPlaying = true
    syncMiniWithPlayback()
    expect(mini.visible).toBe(true)
    expect(mini.showInactive).toHaveBeenCalledTimes(1)
  })

  it('主界面仍在前台时播放开始，不弹出迷你窗口', () => {
    state.trayIsPlaying = true
    const main = createMainWindow({ show: true }) as unknown as FakeWin
    const mini = createMiniWindow() as unknown as FakeWin

    main.emit('focus')
    expect(mini.visible).toBe(false)

    syncMiniWithPlayback()
    expect(mini.visible).toBe(false)
  })

  it('关闭「主界面打开时自动收起」后回到并行双窗口行为', () => {
    setLaunchPrefs({ miniAutoHideOnMain: false })
    const main = createMainWindow({ show: true }) as unknown as FakeWin
    const mini = createMiniWindow() as unknown as FakeWin

    main.emit('focus')
    expect(mini.visible).toBe(true)
    expect(mini.hide).not.toHaveBeenCalled()

    main.emit('minimize')
    expect(mini.showInactive).not.toHaveBeenCalled()
  })
})

describe('冷启动首绘显示与几何恢复', () => {
  it('仅迷你冷启动且存了最大化态时，隐藏的主窗口不得被 maximize() 带出屏幕', async () => {
    writeFileSync(
      join(m.userData, 'main-window-geometry.json'),
      JSON.stringify({ x: 0, y: 0, width: 1200, height: 800, maximized: true }),
    )
    const main = createMainWindow({ show: false }) as unknown as FakeWin
    // 给异步几何恢复留出窗口：若旧逻辑在隐藏态直接 maximize，这里会被拦住
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(main.visible).toBe(false)
    expect(main.maximize).not.toHaveBeenCalled()

    // 后续真实显示主窗口（托盘 / 布局切换）时再补最大化；
    // 用 waitFor 等待异步几何恢复落地，避免高负载下固定 sleep 造成时序抖动
    main.visible = true
    main.emit('show')
    await vi.waitFor(() => expect(main.maximize).toHaveBeenCalledTimes(1), { timeout: 5000 })
  })
})

describe('桌面背景与主界面互不干扰', () => {
  it('壁纸层不转发鼠标移动，且主界面聚焦时通知其挂起绘制', () => {
    const main = createMainWindow({ show: true }) as unknown as FakeWin
    main.emit('focus')

    const bg = createDesktopBackgroundWindow() as unknown as FakeWin
    // 只穿透不转发：全屏窗口逐点转发 mousemove 是「开启桌面背景后主界面卡顿」的来源
    expect(bg.setIgnoreMouseEvents).toHaveBeenCalledWith(true)

    runtimeSpies.safeSend.mockClear()
    showDesktopBackgroundWindow()
    expect(runtimeSpies.safeSend).toHaveBeenCalledWith(
      expect.anything(),
      'desktop-background:main-active',
      true,
    )

    runtimeSpies.safeSend.mockClear()
    main.emit('blur')
    expect(runtimeSpies.safeSend).toHaveBeenCalledWith(
      expect.anything(),
      'desktop-background:main-active',
      false,
    )
  })
})
