/**
 * 主窗口 ↔ 迷你窗口 IPC 桥 smoke
 *
 * 覆盖三类通道行为：
 * 1) 主窗口 → 迷你窗口的音频状态广播（audio-state:update）
 * 2) 迷你窗口 → 主窗口的播放控制转发（mini:control → audio-control）
 * 3) 主进程通道/动作白名单的负向防护（未知通道与未知动作均不投递）
 */
import { expect, test } from './fixtures/electronApp'

test.describe('主窗口 ↔ 迷你窗口 IPC 桥', () => {
  test('主窗口广播的音频状态被迷你窗口接收', async ({ mainPage, miniPage }) => {
    await miniPage.evaluate(() => {
      window.__e2eAudioStates = []
      window.electronAPI.onAudioStateUpdate((data) => window.__e2eAudioStates?.push(data))
    })

    const payload = {
      currentTime: 12.5,
      duration: 200,
      isPlaying: true,
      volume: 0.8,
      isMuted: false,
      song: null,
    }
    await mainPage.evaluate(
      (p) => window.electronAPI.sendToMiniWindow('audio-state:update', p),
      payload
    )

    await expect.poll(() => miniPage.evaluate(() => window.__e2eAudioStates?.length ?? 0)).toBe(1)
    expect(await miniPage.evaluate(() => window.__e2eAudioStates?.[0])).toEqual(payload)
  })

  test('迷你窗口的播放控制被转发到主窗口', async ({ mainPage, miniPage }) => {
    await mainPage.evaluate(() => {
      window.__e2eControls = []
      window.electronAPI.onAudioControl((action, value) => window.__e2eControls?.push({ action, value }))
    })

    await miniPage.evaluate(() => window.electronAPI.sendAudioControl('play-pause'))
    await miniPage.evaluate(() => window.electronAPI.sendAudioControl('seek', 42.5))

    await expect.poll(() => mainPage.evaluate(() => window.__e2eControls?.length ?? 0)).toBe(2)
    const controls = await mainPage.evaluate(() => window.__e2eControls ?? [])
    expect(controls.map((item) => item.action)).toEqual(['play-pause', 'seek'])
    expect(controls[0].value).toBeUndefined()
    expect(controls[1].value).toBe(42.5)
  })

  test('白名单拒绝未知广播通道与未知控制动作', async ({ mainPage, miniPage }) => {
    await mainPage.evaluate(() => {
      window.__e2eAudioStates = []
      window.electronAPI.onAudioStateUpdate((data) => window.__e2eAudioStates?.push(data))
      window.__e2eControls = []
      window.electronAPI.onAudioControl((action, value) => window.__e2eControls?.push({ action, value }))
    })

    // 非白名单通道 / 非白名单动作：主进程应静默拒绝，不得有任何投递
    await mainPage.evaluate(() => window.electronAPI.sendToMiniWindow('evil:channel', { hacked: true }))
    await miniPage.evaluate(() => window.electronAPI.sendAudioControl('evil-action'))
    await mainPage.waitForTimeout(300)

    expect(await mainPage.evaluate(() => window.__e2eAudioStates?.length ?? 0)).toBe(0)
    expect(await mainPage.evaluate(() => window.__e2eControls?.length ?? 0)).toBe(0)
  })
})
