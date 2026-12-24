/**
 * 品牌自定义快捷方式同步单测（P0 回归防线）
 *
 * 覆盖「显示已保存但只变更了部分 / 通知栏变了但桌面与任务栏没变」的根因：
 * 1. icon 未配 iconIndex → Electron 忽略 .lnk 图标字段
 * 2. 开始菜单安装器子目录（Programs\<productName>\）未被改写
 * 3. 任务栏固定项（User Pinned\TaskBar）是独立 .lnk，与桌面互不联动
 * 4. 重写 .lnk 丢弃 AUMID / args → 任务栏分组与跳转列表失效
 * 5. 写入后未通知 Explorer 刷新图标缓存
 * 6. 旧名 .lnk 清理依赖 prevAppName 且未 await → 残留 / 虚假反馈
 * 7. 写入失败被吞，UI 虚假提示已更新
 * 8. 非法名称可导致 .lnk 写入失败或路径穿越
 * 9. 清除图标时主窗口任务栏图标未回落
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'

const m = vi.hoisted(() => ({
  paths: { userData: '', desktop: '', appData: '', fallbackIcon: '', public: '', programData: '' },
  links: new Map<string, Record<string, unknown>>(),
  writeFailPaths: new Set<string>(),
  /** 模拟 shell.writeShortcutLink 返回 false（不抛异常）的路径：旧实现会误记为已更新 */
  writeFalsePaths: new Set<string>(),
  trashFailPaths: new Set<string>(),
  taskbarVerbFail: new Set<string>(),
  /** 模拟 PowerShell 兜底写 .lnk 也失败（如 COM 被策略禁用） */
  wscriptFail: false,
  setIcon: vi.fn(),
  setTitle: vi.fn(),
  setToolTip: vi.fn(),
  setImage: vi.fn(),
  execFile: vi.fn((
    _cmd: string,
    args: string[],
    _opts: unknown,
    cb: (e: Error | null) => void,
  ) => {
    const script = args[3] ?? ''
    // PowerShell 兜底通道：按脚本里的 CreateShortcut('path') 落盘，模拟真实写成功
    if (script.includes('WScript.Shell')) {
      if (m.wscriptFail) { cb(new Error('wscript blocked')); return }
      const hit = /CreateShortcut\('((?:[^']|'')*)'\)/.exec(script)
      const lnkPath = hit ? hit[1].replace(/''/g, "'") : ''
      // writeFailPaths 语义是「该路径彻底写不进去」，兜底通道同样失败
      if (lnkPath && (m.writeFailPaths.has(lnkPath) || m.writeFailPaths.has('*'))) {
        cb(new Error('COM access denied'))
        return
      }
      if (lnkPath) {
        mkdirSync(dirname(lnkPath), { recursive: true })
        writeFileSync(lnkPath, '')
        m.links.set(lnkPath, {})
      }
      cb(null)
      return
    }
    const verb = script.includes("InvokeVerb('TaskbarUnpin')") ? 'TaskbarUnpin'
      : script.includes("InvokeVerb('TaskbarPin')") ? 'TaskbarPin'
      : 'ShellNotify'
    if (m.taskbarVerbFail.has(verb)) cb(new Error(`${verb} blocked`))
    else cb(null)
  }),
}))

/** 生产代码以 process.execPath 判定快捷方式归属，测试夹具须与其一致 */
const OWN_EXE = process.execPath
const FOREIGN_EXE = `${process.execPath}.other`

vi.mock('child_process', () => {
  const execFile = (
    cmd: string,
    args: string[],
    opts: unknown,
    cb: (e: Error | null) => void,
  ) => m.execFile(cmd, args, opts, cb)
  return { execFile, default: { execFile } }
})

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
      const details = m.links.get(p)
      if (!details) throw new Error('invalid lnk')
      return details
    }),
    writeShortcutLink: vi.fn((p: string, _op: string, data: Record<string, unknown>) => {
      if (m.writeFailPaths.has(p) || m.writeFailPaths.has('*')) throw new Error('COM access denied')
      if (m.writeFalsePaths.has(p) || m.writeFalsePaths.has('*')) return false
      m.links.set(p, { ...data })
      writeFileSync(p, '')
      return true
    }),
    trashItem: vi.fn((p: string) => {
      if (m.trashFailPaths.has(p) || m.trashFailPaths.has('*')) {
        return Promise.reject(new Error('Recycle Bin unavailable'))
      }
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

vi.mock('@main/iconPacker', () => ({
  buildIcoFromPng: vi.fn(async (_src: string, dest: string) => { writeFileSync(dest, 'ICO') }),
  buildTrayPngFromImage: vi.fn(async (_src: string, dest: string) => { writeFileSync(dest, 'PNG') }),
}))

import { setBranding, resetBranding, validateAppName, decodePowerShellOutput } from '@main/branding'

function addShortcut(filePath: string, target = OWN_EXE, extra: Record<string, unknown> = {}): void {
  mkdirSync(join(filePath, '..'), { recursive: true })
  writeFileSync(filePath, '')
  m.links.set(filePath, { target, ...extra })
}

function lnkNamesIn(dir: string): string[] {
  return [...m.links.keys()]
    .filter((p) => p.startsWith(dir))
    .map((p) => p.slice(dir.length + 1).replace(/\\/g, '/'))
    .sort()
}

let root = ''
let programs = ''
let pinnedDir = ''
let savedEnv: { PUBLIC?: string; ProgramData?: string } = {}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'qy-brand-'))
  m.paths.userData = join(root, 'userdata')
  m.paths.desktop = join(root, 'desktop')
  m.paths.appData = join(root, 'appdata')
  m.paths.public = join(root, 'public')
  m.paths.programData = join(root, 'programdata')
  programs = join(m.paths.appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
  pinnedDir = join(m.paths.appData, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar')
  m.paths.fallbackIcon = join(root, 'build-icon.ico')
  mkdirSync(m.paths.userData, { recursive: true })
  mkdirSync(m.paths.desktop, { recursive: true })
  mkdirSync(programs, { recursive: true })
  mkdirSync(pinnedDir, { recursive: true })
  writeFileSync(m.paths.fallbackIcon, '')
  m.links.clear()
  m.writeFailPaths.clear()
  m.writeFalsePaths.clear()
  m.trashFailPaths.clear()
  m.taskbarVerbFail.clear()
  savedEnv = { PUBLIC: process.env.PUBLIC, ProgramData: process.env.ProgramData }
  process.env.PUBLIC = m.paths.public
  process.env.ProgramData = m.paths.programData
  vi.clearAllMocks()
})

afterEach(() => {
  if (savedEnv.PUBLIC === undefined) delete process.env.PUBLIC
  else process.env.PUBLIC = savedEnv.PUBLIC
  if (savedEnv.ProgramData === undefined) delete process.env.ProgramData
  else process.env.ProgramData = savedEnv.ProgramData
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
    expect(validateAppName('music\u0001')).toContain('不能包含')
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
    expect(m.links.get(join(installerDir, '星河音乐.lnk'))?.target).toBe(OWN_EXE)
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
    expect(res.shortcut?.failed[0].reason).toContain('COM access denied')
  })

  it('旧快捷方式移入回收站失败时如实反馈，不谎报已更新', async () => {
    addShortcut(join(m.paths.desktop, '青焰音乐日记.lnk'))
    m.trashFailPaths.add('*')
    const res = await setBranding({ appName: '星河音乐' })
    expect(res.shortcut?.ok).toBe(false)
    expect(res.shortcut?.removed).toEqual([])
    expect(res.shortcut?.failed.some((f) => f.reason.includes('旧快捷方式清理失败'))).toBe(true)
  })

  it('writeShortcutLink 返回 false 时不谎报已更新，逐目标标注失败', async () => {
    addShortcut(join(m.paths.desktop, '青焰音乐日记.lnk'))
    m.writeFalsePaths.add('*')
    // 兜底通道也被阻断：两条链路都写不进时才允许报失败（否则属可修复场景）
    m.wscriptFail = true
    const res = await setBranding({ appName: '星河音乐' })
    expect(res.shortcut?.ok).toBe(false)
    expect(res.shortcut?.updated).toEqual([])
    expect(res.shortcut?.failed.some((f) => f.reason.includes('writeShortcutLink'))).toBe(true)
    expect(res.shortcut?.targets?.find((t) => t.label === '桌面')?.ok).toBe(false)
    m.wscriptFail = false
  })

  it('开始菜单子目录写入失败时回落到根目录，入口不丢', async () => {
    const installerDir = join(programs, '青焰音乐日记')
    addShortcut(join(installerDir, '青焰音乐日记.lnk'))
    m.writeFailPaths.add(join(installerDir, '星河音乐.lnk'))
    const res = await setBranding({ appName: '星河音乐' })
    expect(res.shortcut?.ok).toBe(true)
    expect(lnkNamesIn(programs)).toEqual(['星河音乐.lnk'])
    expect(res.shortcut?.targets?.find((t) => t.label === '开始菜单')?.ok).toBe(true)
  })

  it('目标目录尚未创建时先补建父目录再写入，入口不丢', async () => {
    // 桌面被重定向到新目录（或开始菜单层级被清理）时父目录可能不存在：
    // 两条写入通道都会报「无法保存」，属可修复前提而非系统拒绝，应先补建目录
    const freshDesktop = join(root, 'fresh-desktop')
    m.paths.desktop = freshDesktop
    const res = await setBranding({ appName: '星河音乐' })
    expect(res.shortcut?.ok).toBe(true)
    expect(existsSync(join(freshDesktop, '星河音乐.lnk'))).toBe(true)
  })

  it('旧入口已删除且新入口写入失败时，失败明细指向新入口路径', async () => {
    addShortcut(join(m.paths.desktop, '青焰音乐日记.lnk'))
    m.writeFailPaths.add(join(m.paths.desktop, '星河音乐.lnk'))
    const res = await setBranding({ appName: '星河音乐' })
    expect(res.shortcut?.ok).toBe(false)
    expect(res.shortcut?.failed.some((f) => f.path === join(m.paths.desktop, '星河音乐.lnk'))).toBe(true)
  })
})

// 桌面快捷方式与任务栏固定是 Windows 专属链路（PowerShell / 开始菜单 / 公共桌面路径语义），
// 非 Windows 平台无法真实执行（CI 为 ubuntu）；Windows 本地与发版机仍全量运行
describe.skipIf(process.platform !== 'win32')('桌面/任务栏图标生效链路', () => {
  it('自定义图标写入 .lnk 时同时设置 icon 与 iconIndex（Electron 契约）', async () => {
    addShortcut(join(m.paths.desktop, '青焰音乐日记.lnk'))
    // 直接构造一个已落盘的 .ico 副本路径，避免依赖真实 PNG 转码
    const ico = join(m.paths.userData, 'branding-icons', 'custom-icon.ico')
    mkdirSync(join(ico, '..'), { recursive: true })
    writeFileSync(ico, '')
    // 通过 branding.json 注入既有 iconPath，触发仅图标变更的快捷方式重写
    writeFileSync(join(m.paths.userData, 'branding.json'), JSON.stringify({ iconPath: ico }), 'utf-8')
    const res = await setBranding({ appName: '星河音乐' })
    expect(res.shortcut?.ok).toBe(true)
    const written = m.links.get(join(m.paths.desktop, '星河音乐.lnk'))
    expect(written?.icon).toBe(ico)
    expect(written?.iconIndex).toBe(0)
  })

  it('任务栏固定项先取消旧固定，再固定新名快捷方式并继承 AUMID/图标', async () => {
    const oldPinned = join(pinnedDir, '青焰音乐日记.lnk')
    addShortcut(oldPinned, OWN_EXE, {
      appUserModelId: 'com.qingyan.musicplayer',
      args: '--pinned-arg',
      iconIndex: 0,
    })
    addShortcut(join(m.paths.desktop, '青焰音乐日记.lnk'))

    const res = await setBranding({ appName: '星河音乐' })
    expect(res.shortcut?.ok).toBe(true)
    // 旧固定项与新桌面项均被清理，任务栏固定目录只剩新名快捷方式
    expect(res.shortcut?.removed).toContain(oldPinned)
    expect(lnkNamesIn(pinnedDir)).toEqual(['星河音乐.lnk'])
    const pinned = m.links.get(join(pinnedDir, '星河音乐.lnk'))
    expect(pinned?.target).toBe(OWN_EXE)
    expect(pinned?.description).toBe('星河音乐')
    expect(pinned?.appUserModelId).toBe('com.qingyan.musicplayer')
    expect(pinned?.args).toBe('--pinned-arg')
    // 顺序断言：先 TaskbarUnpin，后 TaskbarPin
    const scripts = m.execFile.mock.calls.map((c) => c[1][3] as string)
    const unpinIdx = scripts.findIndex((s) => s.includes("InvokeVerb('TaskbarUnpin')"))
    const pinIdx = scripts.findIndex((s) => s.includes("InvokeVerb('TaskbarPin')"))
    expect(unpinIdx).toBeGreaterThanOrEqual(0)
    expect(pinIdx).toBeGreaterThan(unpinIdx)
  })

  it('任务栏取消固定或重新固定失败时如实反馈，不谎报成功', async () => {
    addShortcut(join(pinnedDir, '青焰音乐日记.lnk'))
    m.taskbarVerbFail.add('TaskbarPin')
    const res = await setBranding({ appName: '星河音乐' })
    expect(res.shortcut?.ok).toBe(false)
    expect(res.shortcut?.failed.some((f) => f.reason.includes('固定失败'))).toBe(true)
    expect(lnkNamesIn(pinnedDir)).toEqual(['星河音乐.lnk'])
  })

  it('用户未固定任务栏时不主动创建固定项', async () => {
    addShortcut(join(m.paths.desktop, '青焰音乐日记.lnk'))
    const res = await setBranding({ appName: '星河音乐' })
    expect(res.shortcut?.ok).toBe(true)
    expect(lnkNamesIn(pinnedDir)).toEqual([])
    expect(m.execFile.mock.calls.some((c) => (c[1][3] as string).includes('InvokeVerb'))).toBe(false)
  })

  it('重写已有 .lnk 时继承 AUMID / args / toastActivatorClsid', async () => {
    addShortcut(join(m.paths.desktop, '青焰音乐日记.lnk'), OWN_EXE, {
      appUserModelId: 'com.qingyan.musicplayer',
      args: '--open-arg',
      toastActivatorClsid: '{00000000-0000-0000-0000-000000000001}',
    })
    const res = await setBranding({ appName: '星河音乐' })
    expect(res.shortcut?.ok).toBe(true)
    const written = m.links.get(join(m.paths.desktop, '星河音乐.lnk'))
    expect(written?.appUserModelId).toBe('com.qingyan.musicplayer')
    expect(written?.args).toBe('--open-arg')
    expect(written?.toastActivatorClsid).toBe('{00000000-0000-0000-0000-000000000001}')
  })

  it('写入后通知 Explorer 刷新图标缓存', async () => {
    addShortcut(join(m.paths.desktop, '青焰音乐日记.lnk'))
    await setBranding({ appName: '星河音乐' })
    expect(m.execFile).toHaveBeenCalled()
    const command = m.execFile.mock.calls[0][1][3] as string
    expect(command).toContain('SHChangeNotify')
    expect(command).toContain('0x2000')
  })

  it('公共桌面有本应用入口时同步，无入口时跳过不报错', async () => {
    const res1 = await setBranding({ appName: '星河音乐' })
    expect(res1.shortcut?.ok).toBe(true)
    expect(m.writeFailPaths.has('*')).toBe(false)

    const pubLnk = join(m.paths.public, 'Desktop', '青焰音乐日记.lnk')
    addShortcut(pubLnk)
    m.writeFailPaths.add('*')
    const res2 = await setBranding({ appName: '银河音乐' })
    expect(res2.shortcut?.ok).toBe(false)
    expect(res2.shortcut?.failed.some((f) => f.label === '公共桌面')).toBe(true)
  })

  // Electron 44.x 实测 shell.writeShortcutLink 在部分环境恒定返回 false（create/update/replace 全失败），
  // 若不兜底，改品牌后桌面与开始菜单入口会同时消失
  it('writeShortcutLink 恒返回 false 时用 PowerShell 兜底写入成功', async () => {
    addShortcut(join(m.paths.desktop, '青焰音乐日记.lnk'))
    m.writeFalsePaths.add('*')
    const res = await setBranding({ appName: '星河音乐' })
    expect(res.shortcut?.ok).toBe(true)
    expect(lnkNamesIn(m.paths.desktop)).toEqual(['星河音乐.lnk'])
    expect(m.execFile.mock.calls.some((c) => (c[1][3] as string).includes('WScript.Shell'))).toBe(true)
  })

  it('兜底也失败时如实反馈两种原因，不谎报成功', async () => {
    addShortcut(join(m.paths.desktop, '青焰音乐日记.lnk'))
    m.writeFalsePaths.add('*')
    m.wscriptFail = true
    const res = await setBranding({ appName: '星河音乐' })
    expect(res.shortcut?.ok).toBe(false)
    const reason = res.shortcut?.failed[0].reason ?? ''
    expect(reason).toContain('writeShortcutLink')
    expect(reason).toContain('PowerShell')
    m.wscriptFail = false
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

/** 最小 1×1 PNG，用于内置预设图标 dataURL 通道测试 */
const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

describe('内置推荐图标与一键恢复', () => {
  it('预设 PNG dataURL 走与上传一致的 ICO/托盘转码，临时源文件不残留', async () => {
    addShortcut(join(m.paths.desktop, '青焰音乐日记.lnk'))
    const res = await setBranding({ iconDataUrl: PNG_DATA_URL, presetId: 'note' })
    expect(res.error).toBeUndefined()
    expect(res.presetId).toBe('note')
    const iconDir = join(m.paths.userData, 'branding-icons')
    expect(existsSync(join(iconDir, 'custom-icon.ico'))).toBe(true)
    expect(existsSync(join(iconDir, 'custom-icon-tray.png'))).toBe(true)
    expect(existsSync(join(iconDir, 'preset-source.png'))).toBe(false)
    const written = JSON.parse(readFileSync(join(m.paths.userData, 'branding.json'), 'utf-8'))
    expect(written.presetId).toBe('note')
    expect(written.prevAppName).toBeUndefined()
    const lnk = m.links.get(join(m.paths.desktop, '青焰音乐日记.lnk'))
    expect(lnk?.icon).toBe(join(iconDir, 'custom-icon.ico'))
    expect(lnk?.iconIndex).toBe(0)
  })

  it('非法 dataURL 被拒绝且不改动已有配置', async () => {
    await setBranding({ appName: '星河音乐', iconDataUrl: PNG_DATA_URL, presetId: 'note' })
    const bad = await setBranding({ iconDataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' })
    expect(bad.error).toContain('PNG')
    expect(bad.appName).toBe('星河音乐')
    expect(bad.presetId).toBe('note')
  })

  it('一键恢复默认清空配置、图标副本与快捷方式自定义图标字段', async () => {
    addShortcut(join(m.paths.desktop, '青焰音乐日记.lnk'))
    await setBranding({ appName: '星河音乐', iconDataUrl: PNG_DATA_URL, presetId: 'heart' })
    const res = await resetBranding()
    expect(res.shortcut?.ok).toBe(true)
    expect(res.appName).toBeUndefined()
    expect(res.iconPath).toBeUndefined()
    expect(res.presetId).toBeUndefined()
    const iconDir = join(m.paths.userData, 'branding-icons')
    expect(existsSync(join(iconDir, 'custom-icon.ico'))).toBe(false)
    expect(existsSync(join(iconDir, 'custom-icon-tray.png'))).toBe(false)
    expect(JSON.parse(readFileSync(join(m.paths.userData, 'branding.json'), 'utf-8'))).toEqual({})
    const lnk = m.links.get(join(m.paths.desktop, '青焰音乐日记.lnk'))
    expect(lnk?.icon).toBeUndefined()
    expect(lnk?.iconIndex).toBeUndefined()
  })
})

describe('PowerShell 输出解码（快捷方式失败原因不再乱码）', () => {
  it('GBK 字节按 GBK 解码出中文', () => {
    // 简体中文 Windows 的 PowerShell 5.1 以代码页 936 写 stderr：
    // 「无法保存」GBK 字节 = CE DE B7 A8 B1 A3 B4 E6
    const gbk = Buffer.from([0xce, 0xde, 0xb7, 0xa8, 0xb1, 0xa3, 0xb4, 0xe6])
    expect(decodePowerShellOutput(gbk)).toBe('无法保存')
  })

  it('本身就是合法 UTF-8 时原样返回', () => {
    expect(decodePowerShellOutput(Buffer.from('无法保存快捷方式', 'utf8'))).toBe('无法保存快捷方式')
  })

  it('空输入与原样字符串兼容', () => {
    expect(decodePowerShellOutput(undefined)).toBe('')
    expect(decodePowerShellOutput(null)).toBe('')
    expect(decodePowerShellOutput('already decoded')).toBe('already decoded')
  })
})
