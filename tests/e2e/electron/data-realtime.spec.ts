/**
 * 数据治理 E2E：真实 Electron + 真实 chokidar + 真实 IPC
 *
 * 覆盖单元测试无法证明的部分：
 * 1. 文件写入 → chokidar → 主进程去抖 → IPC → 渲染 store 的真实端到端延迟；
 * 2. `configureRealtimeSync` IPC 往返与参数生效；
 * 3. 设置面板“数据治理”配置写入 localStorage；
 * 4. 手动清理在真实 Dexie 审计库中落日志，并可回滚。
 */

import { expect, test } from './fixtures/electronApp'
import { clickNav, enterApp } from './fixtures/appHelpers'
import { MUSIC_DIR, injectMusic, prepareMusicFiles } from './fixtures/testMusic'
import { readdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'

declare global {
  interface Window {
    /** E2E：qy:fs-applied 事件采样（detectedAt 来自主进程） */
    __e2eSyncSamples?: Array<{
      detectedAt: number
      emittedAt: number
      appliedAt: number
      latency: number
      added: string[]
      removed: string[]
      result: { addedCount: number; removedCount: number }
    }>
  }
}

/** 生成极小合法 WAV（0.2s / 8kHz / 16bit / 单声道） */
function makeWav(freq: number): Buffer {
  const sampleRate = 8000
  const seconds = 0.2
  const samples = Math.floor(sampleRate * seconds)
  const dataSize = samples * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < samples; i++) {
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 6000), 44 + i * 2)
  }
  return buf
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)]
}

/** 脏数据用例会临时删除仓库夹具，无论成败都在收尾时恢复 */
let dirtyAudioBackup: { path: string; data: Buffer } | null = null

test.afterAll(() => {
  if (dirtyAudioBackup) {
    writeFileSync(dirtyAudioBackup.path, dirtyAudioBackup.data)
    dirtyAudioBackup = null
  }
})

/** 在主窗口注册 qy:fs-applied 采样器（detectedAt 来自主进程） */
async function armSyncCollector(mainPage: import('@playwright/test').Page): Promise<void> {
  await mainPage.evaluate(() => {
    window.__e2eSyncSamples = []
    const armed = window as unknown as { __e2eSyncCollectorArmed?: boolean }
    // 重复 arm 只重置样本，不重复注册监听器（否则同一事件会被 push 两次）
    if (armed.__e2eSyncCollectorArmed) return
    armed.__e2eSyncCollectorArmed = true
    window.addEventListener('qy:fs-applied', (event) => {
      const detail = (event as CustomEvent).detail as {
        detectedAt: number
        emittedAt: number
        appliedAt: number
        added: string[]
        removed: string[]
        result: { addedCount: number; removedCount: number }
      }
      window.__e2eSyncSamples?.push({
        ...detail,
        latency: detail.appliedAt - detail.detectedAt,
      })
    })
  })
}

/** 连续写入文件并等待每个文件的 qy:fs-applied 采样 */
async function writeAndCollect(
  mainPage: import('@playwright/test').Page,
  prefix: string,
  count: number,
): Promise<Array<{ latency: number; result: { addedCount: number } }>> {
  for (let i = 0; i < count; i++) {
    const file = join(MUSIC_DIR, `${prefix}-${String(i).padStart(2, '0')}.wav`)
    writeFileSync(file, makeWav(500 + i * 10))
    await mainPage.waitForFunction(
      (expected) => (window.__e2eSyncSamples?.length ?? 0) >= expected,
      i + 1,
      { timeout: 5000 },
    )
  }
  return mainPage.evaluate(() => window.__e2eSyncSamples ?? [])
}

test.describe.serial('数据治理实时链路', () => {
  test('默认实时参数下，文件新增端到端延迟满足 100ms', async ({
    electronApp,
    mainPage,
  }) => {
    test.setTimeout(120_000)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    // 不改配置，使用默认 40ms 稳定 + 40ms 去抖
    await mainPage.waitForTimeout(500)
    await armSyncCollector(mainPage)

    // 预热：首个事件可能叠加 watcher 首次 ready / JIT / 磁盘冷启动抖动，
    // 先写一个不计入 SLA 的 warmup 文件（命名会被后续用例的 dflt-* 清理覆盖），
    // 等首条 fs:changed 端到端落地后再重置采样器，测量稳定态延迟。
    writeFileSync(join(MUSIC_DIR, 'dflt-warm.wav'), makeWav(400))
    await mainPage.waitForFunction(
      () => (window.__e2eSyncSamples?.length ?? 0) >= 1,
      undefined,
      { timeout: 5000 },
    )
    await armSyncCollector(mainPage)

    const samples = await writeAndCollect(mainPage, 'dflt', 12)
    expect(samples).toHaveLength(12)
    const latencies = samples.map((sample) => sample.latency)
    const p95 = percentile(latencies, 0.95)
    const max = Math.max(...latencies)
    console.log(
      `[perf] 默认配置新增 P50=${percentile(latencies, 0.5).toFixed(1)}ms ` +
        `P95=${p95.toFixed(1)}ms max=${max.toFixed(1)}ms`,
    )
    expect(p95).toBeLessThanOrEqual(100)
    expect(max).toBeLessThanOrEqual(250)
  })

  test('文件新增/删除的端到端延迟满足 100ms（可配置实时参数）', async ({
    electronApp,
    mainPage,
  }) => {
    test.setTimeout(120_000)
    await enterApp(mainPage)
    // 注入目录：同时触发 authorizeDirectory → chokidar 开始监控
    await injectMusic(electronApp, mainPage)

    // 通过真实 IPC 下发更快的采集参数（同时验证主进程夹紧后的返回值）
    const applied = await mainPage.evaluate(() =>
      window.electronAPI.configureRealtimeSync({
        enabled: true,
        debounceMs: 10,
        stabilityThresholdMs: 10,
        pollIntervalMs: 10,
        maxBatch: 200,
      }),
    )
    expect(applied.debounceMs).toBe(10)
    expect(applied.stabilityThresholdMs).toBe(10)
    // 等待 watcher 重建完成
    await mainPage.waitForTimeout(400)
    await armSyncCollector(mainPage)

    const COUNT = 25
    const addSamples = await writeAndCollect(mainPage, 'rt', COUNT)
    expect(addSamples).toHaveLength(COUNT)
    for (const sample of addSamples) {
      expect(sample.result.addedCount).toBe(1)
    }

    const addLatencies = addSamples.map((sample) => sample.latency)
    const addP95 = percentile(addLatencies, 0.95)
    const addMax = Math.max(...addLatencies)
    console.log(
      `[perf] 文件新增 detectedAt→state P50=${percentile(addLatencies, 0.5).toFixed(1)}ms ` +
        `P95=${addP95.toFixed(1)}ms max=${addMax.toFixed(1)}ms`,
    )
    expect(addP95).toBeLessThanOrEqual(100)
    // 允许单次环境抖动（磁盘 / GC），但 P95 是硬指标
    expect(addMax).toBeLessThanOrEqual(250)

    // 删除一个文件：同样验证结构刷新延迟
    const removedFile = join(MUSIC_DIR, 'rt-00.wav')
    unlinkSync(removedFile)
    await mainPage.waitForFunction(
      (expected) => (window.__e2eSyncSamples?.length ?? 0) >= expected,
      COUNT + 1,
      { timeout: 5000 },
    )
    const allSamples = await mainPage.evaluate(() => window.__e2eSyncSamples ?? [])
    const removeSample = allSamples[allSamples.length - 1]
    expect(removeSample.result.removedCount).toBe(1)
    const removeLatency = removeSample.latency
    console.log(`[perf] 文件删除 detectedAt→state=${removeLatency.toFixed(1)}ms`)
    expect(removeLatency).toBeLessThanOrEqual(100)
  })

  test('设置面板数据治理配置可写入 localStorage，手动清理可落库并回滚', async ({
    mainPage,
  }) => {
    test.setTimeout(90_000)
    await enterApp(mainPage)
    await clickNav(mainPage, '设置')
    await expect(
      mainPage.getByRole('heading', { level: 3, name: '数据治理' }),
    ).toBeVisible()

    // 规则开关：点击后应持久化到 localStorage
    await mainPage.getByText('失效文件条目', { exact: true }).click()
    const persisted = await mainPage.evaluate(() => {
      const raw = localStorage.getItem('qingyan-governance-config')
      return raw ? JSON.parse(raw) : null
    })
    expect(persisted?.rules?.missing_file?.enabled).toBe(false)
    await mainPage.getByText('失效文件条目', { exact: true }).click()

    // 真实清理：引擎 + Dexie 审计库；空脏数据也应生成一条可回滚日志
    await mainPage.getByRole('button', { name: '立即执行清理' }).click()
    await expect(mainPage.getByText(/清理完成|清理未执行/)).toBeVisible({ timeout: 15_000 })
    await expect(mainPage.getByText('最近清理日志（可回滚）')).toBeVisible({ timeout: 10_000 })

    const rollbackButton = mainPage.getByRole('button', { name: '回滚' }).first()
    await expect(rollbackButton).toBeVisible()
    await rollbackButton.click()
    await expect(mainPage.getByText('回滚完成：已按清理快照恢复数据')).toBeVisible({
      timeout: 10_000,
    })
  })

  test('真实脏数据（歌单失效引用）清理后可回滚恢复', async ({ electronApp, mainPage }) => {
    test.setTimeout(120_000)
    await enterApp(mainPage)

    // 仅清理前面用例生成的临时音频（dflt/rt），保留仓库内已跟踪的 e2e-* 固定夹具。
    // 目标歌曲经批量添加弹窗搜索加入（内联快加栏已由 AddSongsModal 替代）。
    prepareMusicFiles()
    for (const file of readdirSync(MUSIC_DIR)) {
      if (/^(dflt|rt)-.*\.wav$/.test(file)) {
        unlinkSync(join(MUSIC_DIR, file))
      }
    }
    await injectMusic(electronApp, mainPage)

    // 关闭自动清理，构造“文件已删、歌单仍引用”的脏状态，避免被后台自动修复
    await clickNav(mainPage, '设置')
    for (const label of [
      '文件变更后触发校验清理',
      '用户操作（歌单 / 编辑）后触发校验清理',
      '启用定时清理（与变更触发构成双重机制）',
    ]) {
      await mainPage.getByText(label, { exact: true }).click()
    }

    // 新建歌单并加入一首真实歌曲
    await clickNav(mainPage, '歌单')
    await mainPage.getByRole('button', { name: '+ 新建歌单' }).click()
    await mainPage.getByPlaceholder('歌单名称').fill('回滚测试歌单')
    await mainPage.getByPlaceholder('歌单名称').press('Enter')

    // 只保留两首有效歌曲，目标歌曲通过「添加歌曲」弹窗搜索加入（AddSongsModal）
    await mainPage.getByRole('button', { name: '添加歌曲' }).click()
    await mainPage.getByRole('textbox', { name: '搜索歌曲' }).fill('e2e-song-a')
    await mainPage.getByRole('checkbox', { name: '选择 e2e-song-a' }).check()
    await mainPage.getByRole('button', { name: /添加 1 首/ }).click()
    const title = 'e2e-song-a'
    await expect(mainPage.getByText(/1 首歌曲/)).toBeVisible()

    // 删除音频文件：文件联动会把歌曲移出曲库，但歌单仍保留失效 id
    const audioFile = join(MUSIC_DIR, `${title}.wav`)
    const backup = readFileSync(audioFile)
    dirtyAudioBackup = { path: audioFile, data: backup }
    unlinkSync(audioFile)
    await mainPage.waitForTimeout(1200)

    // 手动清理：应识别并修正 1 个歌单的失效引用
    await clickNav(mainPage, '设置')
    await mainPage.getByRole('button', { name: '立即执行清理' }).click()
    await expect(mainPage.getByText(/修正 1 个歌单/)).toBeVisible({ timeout: 15_000 })

    // 恢复音频文件，并用「重新扫描」显式触发入库，避免依赖一次性的 chokidar add 事件
    // （重新扫描入口已收敛至「设置 → 音乐文件夹」，音乐库头部不再重复，见 changelog）
    writeFileSync(audioFile, backup)
    await clickNav(mainPage, '设置')
    await mainPage.getByRole('button', { name: /重新扫描/ }).click()
    await expect(mainPage.getByText(/已重新扫描/)).toBeVisible({ timeout: 15_000 })
    // 扫描在后台完成；用播放页搜索确认目标曲已重新入库（列表已虚拟滚动，不能直接数行）
    await mainPage.waitForTimeout(1200)
    await clickNav(mainPage, '播放')
    await mainPage.locator('[data-player-tab="library"]').click()
    await mainPage.locator('#search-input').fill(title)
    await expect(mainPage.getByText(title).first()).toBeVisible({ timeout: 15_000 })

    // 回滚：歌单 before 快照恢复，失效引用应重新出现并可解析
    await clickNav(mainPage, '设置')
    const rollbackButton = mainPage.getByRole('button', { name: '回滚' }).first()
    await rollbackButton.click()
    await expect(mainPage.getByText('回滚完成：已按清理快照恢复数据')).toBeVisible({
      timeout: 10_000,
    })

    await clickNav(mainPage, '歌单')
    await expect(mainPage.getByText(/1 首歌曲/)).toBeVisible({ timeout: 10_000 })
  })
})
