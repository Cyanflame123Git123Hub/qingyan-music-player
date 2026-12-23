import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const mocks = vi.hoisted(() => ({
  userData: '',
  warn: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { getPath: () => mocks.userData },
}))

vi.mock('@main/runtime', () => ({
  warn: mocks.warn,
}))

import { DEFAULT_LAUNCH_PREFS, getLaunchPrefs, loadLaunchPrefs, setLaunchPrefs } from '@main/launch-prefs'

describe('主进程启动偏好', () => {
  beforeEach(() => {
    mocks.userData = mkdtempSync(join(tmpdir(), 'launch-prefs-test-'))
    mocks.warn.mockClear()
  })

  afterEach(() => {
    rmSync(mocks.userData, { recursive: true, force: true })
  })

  it('读取合法 JSON 并收敛非法字段；损坏文件回落默认并告警', () => {
    writeFileSync(join(mocks.userData, 'launch-prefs.json'), JSON.stringify({
      fileAssocMiniOnly: false,
      miniAlwaysOnTop: 'yes',
    }), 'utf-8')
    expect(loadLaunchPrefs()).toEqual({
      fileAssocMiniOnly: false,
      miniAlwaysOnTop: DEFAULT_LAUNCH_PREFS.miniAlwaysOnTop,
      trayClickMini: DEFAULT_LAUNCH_PREFS.trayClickMini,
    })

    writeFileSync(join(mocks.userData, 'launch-prefs.json'), '{broken', 'utf-8')
    expect(loadLaunchPrefs()).toEqual(DEFAULT_LAUNCH_PREFS)
    expect(mocks.warn).toHaveBeenCalledTimes(1)
  })

  it('连续设置串行写盘，最终磁盘内容为最后一次内存态', async () => {
    loadLaunchPrefs()
    setLaunchPrefs({ fileAssocMiniOnly: false })
    setLaunchPrefs({ miniAlwaysOnTop: false })
    setLaunchPrefs({ trayClickMini: false, fileAssocMiniOnly: true })
    expect(getLaunchPrefs()).toEqual({
      fileAssocMiniOnly: true,
      miniAlwaysOnTop: false,
      trayClickMini: false,
    })

    const file = join(mocks.userData, 'launch-prefs.json')
    await vi.waitFor(() => {
      expect(JSON.parse(readFileSync(file, 'utf-8'))).toEqual(getLaunchPrefs())
    })
  })
})
