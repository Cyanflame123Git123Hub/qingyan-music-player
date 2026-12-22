/**
 * 品牌自定义快捷方式同步单测（P0 回归防线）
 *
 * 覆盖「显示已保存但只变更了部分」的根因：
 * 1. 开始菜单安装器子目录（Programs\<productName>\）未被改写
 * 2. 旧名 .lnk 清理依赖 prevAppName，首次改名/连续改名残留旧入口
 * 3. writeShortcutLink 失败被吞，UI 虚假提示已更新
 * 4. 非法名称可导致 .lnk 写入失败或路径穿越
 * 5. 清除图标时主窗口任务栏图标未回落
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const m = vi.hoisted(() => ({
  paths: { userData: '', desktop: '', appData: '', fallbackIcon: '' },
  links: new Map<string, string>(),
  writeFailPaths: new Set<string>(),
  setIcon: vi.fn(),
  setTitle: vi.fn(),
  setToolTip: vi.fn(),
  setImage: vi.fn(),
}))

/** 生产代码以 process.execPath 判定快捷方式归属，测试夹具须与其一致 */
const OWN_EXE = process.execPath
const FOREIGN_EXE = `${process.execPath}.other`

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return m.paths.userData
      if (name === 'desktop') return m.paths.desktop
      if (name === 'appData') return m.paths.appData
      return m.paths.userData
    }),
    getAppPath: vi.fn(() => 'C:\\Program Files\\QingYan\\resources\\app.asar'),
  },
  BrowserWindow: { getAllWindows: () => [] },
  shell: {
    readShortcutLink: vi.fn((p: string) => {
      const target = m.links.get(p)
      if (!target) throw new Error('invalid lnk')
      return { target }
    }),
    writeShortcutLink: vi.fn((p: string, _op: string, data: { target: string }) => {
      if (m.writeFailPaths.has(p) || m.writeFailPaths.has('*')) throw new Error('COM access denied')
      m.links.set(p, data.target)
      writeFileSync(p, '')
    }),
    trashItem: vi.fn((p: string) => {
      m.links.delete(p)
      if (existsSync(p)) rmSync(p)
      return Promise.resolve()
    }),
  },
}))

vi.mock('@main/runtime', () => ({
  getTrayIconPath: vi.fn(() => 'C:\\app\\assets\\tray\\icon.png'),
  getTaskbarIconPath: vi.fn(() => m.paths.fallbackIcon),
  log: vi.fn(),
  warn: vi.fn(),
  err: vi.fn(),
  safeSend: vi.fn(),
}))

vi.mock('@main/state', () => ({
  state: {
    mainWindow: { setIcon: m.setIcon, setTitle: m.setTitle, isDestroyed: () => false },
    trayInstance: { setImage: m.setImage, setToolTip: m.setToolTip, isDestroyed: () => false },
    trayIsPlaying: false,
    trayPlayingIconPath: null,
  },
}))

import { setBranding, resetBranding, validateAppName } from '@main/branding'

function addShortcut(filePath: string, target = OWN_EXE): void {
  mkdirSync(join(filePath, '..'), { recursive: true })
  writeFileSync(filePath, '')
  m.links.set(filePath, target)
}

function lnkNamesIn(dir: string): string[] {
  return [...m.links.keys()]
    .filter((p) => p.startsWith(dir))
    .map((p) => p.slice(dir.length + 1).replace(/\\/g, '/'))
    .sort()
}

let root = ''
let programs = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'qy-brand-'))
  m.paths.userData = join(root, 'userdata')
  m.paths.desktop = join(root, 'desktop')
  m.paths.appData = join(root, 'appdata')
  programs = join(m.paths.appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
  m.paths.fallbackIcon = join(root, 'build-icon.ico')
  mkdirSync(m.paths.userData, { recursive: true })
  mkdirSync(m.paths.desktop, { recursive: true })
  mkdirSync(programs, { recursive: true })
  writeFileSync(m.paths.fallbackIcon, '')
  m.links.clear()
  m.writeFailPaths.clear()
  vi.clearAllMocks()
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('validateAppName', () => {
  it('接受合法名称与空串（空串表示清除自定义）', () => {
    expect(validateAppName('星河音乐')).toBeNull()
    expect(validateAppName('  My Music 2 ')).toBeNull()
    expect(validateAppName('')).toBeNull()
  })

  it('拒绝过长、非法字符、保留名与尾随点', () => {
    expect(validateAppName('a'.repeat(61))).toContain('过长')
    expect(validateAppName('My:Music')).toContain('不能包含')
    expect(validateAppName('..\\escape')).toContain('不能包含')
    expect(validateAppName('CON')).toContain('保留名')
    expect(validateAppName('music.')).toContain('点号结尾')
  })

  it('非法名称被 setBranding 拒绝且不落盘', async () => {
    const res = await setBranding({ appName: 'My:Music' })
    expect(res.error).toContain('不能包含')
    expect(res.appName).toBeUndefined()
    expect(res.shortcut).toBeUndefined()
  })
})

describe('updateShortcuts 全量发现与清理', () => {
  it('首次改名同时清理桌面默认入口与安装器开始菜单子目录入口', async () => {
    addShortcut(join(m.paths.desktop, '青焰音乐日记.lnk'))
    const installerDir = join(programs, '青焰音乐日记')
    addShortcut(join(installerDir, '青焰音乐日记.lnk'))
    // 非本应用快捷方式不得触碰
    addShortcut(join(m.paths.desktop, '其他软件.lnk'), FOREIGN_EXE)

    const res = await setBranding({ appName: '星河音乐' })
    expect(res.error).toBeUndefined()
    expect(res.shortcut?.ok).toBe(true)
    expect(lnkNamesIn(m.paths.desktop)).toEqual(['其他软件.lnk', '星河音乐.lnk'])
    // 开始菜单保留安装器子目录层级，原地改名，不产生根目录重复入口
    expect(lnkNamesIn(programs)).toEqual(['青焰音乐日记/星河音乐.lnk'])
    expect(m.links.get(join(installerDir, '星河音乐.lnk'))).toBe(OWN_EXE)
  })

  it('连续改名 A→B→C 不依赖 prevAppName，全部旧入口被清理', async () => {
    addShortcut(join(m.paths.desktop, '青焰音乐日记.lnk'))
    await setBranding({ appName: 'A音乐' })
    await setBranding({ appName: 'B音乐' })
    await setBranding({ appName: 'C音乐' })
    expect(lnkNamesIn(m.paths.desktop)).toEqual(['C音乐.lnk'])
  })

  it('恢复默认时无条件清理所有自定义入口并写回默认名', async () => {
    addShortcut(join(m.paths.desktop, '青焰音乐日记.lnk'))
    await setBranding({ appName: 'A音乐' })
    const res = await resetBranding()
    expect(res.shortcut?.ok).toBe(true)
    expect(lnkNamesIn(m.paths.desktop)).toEqual(['青焰音乐日记.lnk'])
  })

  it('快捷方式写入失败时返回 failed 明细，不静默报成功', async () => {
    m.writeFailPaths.add('*')
    const res = await setBranding({ appName: '星河音乐' })
    expect(res.appName).toBe('星河音乐')
    expect(res.shortcut?.ok).toBe(false)
    expect(res.shortcut?.failed.length).toBeGreaterThan(0)
    expect(res.shortcut?.failed[0].reason).toBe('COM access denied')
  })
})

describe('图标回落', () => {
  it('清除自定义图标时主窗口任务栏图标回落构建图标', async () => {
    await setBranding({ appName: '星河音乐' })
    m.setIcon.mockClear()
    const res = await resetBranding()
    expect(res.shortcut?.ok).toBe(true)
    expect(m.setIcon).toHaveBeenCalledWith(m.paths.fallbackIcon)
  })
})
