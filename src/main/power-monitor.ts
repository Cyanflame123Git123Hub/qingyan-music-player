/**
 * 系统电源事件处理（R1）
 *
 * Windows / macOS 休眠（S3/S4/hibernate）恢复后，音频输出设备（尤其 WASAPI 独占）
 * 与 mpv 的 IPC 通道会随宿主进程一起失效，主进程不感知则表现为「恢复后无声」。
 *
 * 本模块在 app ready 时注册 powerMonitor.on('resume')：
 * - 重新探测可用音频输出设备；
 * - 若设备列表相较恢复前变化，走 setAudioOutput（先停主 mpv 再按新参数重启，
 *   复用 controller 既有的恢复链路）重新建立播放；
 * - 无论设备是否变化，都重启频谱解码支路（SpectrumBridge 的独立 mpv 编码子进程
 *   在休眠期同样会掉线，需重对齐，否则恢复后频谱卡死 / 饥饿重启循环）。
 *
 * 与 MpvManager 解耦：只通过其既有公开方法（getAudioDevices / setAudioOutput /
 * restartSpectrumBridge / getState）驱动，不触碰 controller 内部状态。
 */

import { powerMonitor } from 'electron'
import { getMpvManager } from './mpv/MpvManager'
import { log, warn } from './runtime'

/** 恢复前设备指纹（设备 id join('|') 字符串，比较时无 JSON 序列化开销） */
let lastDeviceFingerprint = ''
/** 已注册标记：避免重复调用 startPowerMonitor 挂载多个 resume 监听 */
let powerMonitorStarted = false

/** 记录当前可用设备指纹（设备列表 join，变化才触发重启链路） */
function snapshotDevices(): void {
  try {
    lastDeviceFingerprint = getMpvManager().getAudioDevices().map((d) => d.id).join('|')
  } catch {
    lastDeviceFingerprint = ''
  }
}

/**
 * app ready 时调用：注册电源事件监听。
 * 首次进入即记录设备指纹，作为 resume 后的比较基线。
 * 幂等：重复调用直接返回，不重复注册 powerMonitor.on('resume')。
 */
export function startPowerMonitor(): void {
  if (powerMonitorStarted) return
  powerMonitorStarted = true
  snapshotDevices()

  powerMonitor.on('resume', () => {
    void onSystemResume()
  })
}

/** 主动切换输出设备后刷新指纹基线，避免下次 resume 把已生效的切换误判为「设备变化」 */
export function syncPowerDeviceFingerprint(): void {
  snapshotDevices()
}

/** 系统休眠恢复后的修复链路（异步，不阻塞主线程消息泵） */
async function onSystemResume(): Promise<void> {
  const manager = getMpvManager()
  const prevConnected = manager.getState().connected

  log('[PowerMonitor] system resume detected, prevConnected=', prevConnected)

  // 1) 探测当前可用设备；与恢复前指纹比较
  let devices: Array<{ id: string; name: string }> = []
  try {
    devices = manager.getAudioDevices()
  } catch (e) {
    warn(`[PowerMonitor] 设备探测失败: ${e}`)
  }
  const currentFingerprint = devices.map((d) => d.id).join('|')
  const devicesChanged = currentFingerprint !== lastDeviceFingerprint

  // 2) 设备变化（或主 mpv 已断开）时，重放当前音频输出配置，让 controller
  //    走「stop → start → load 恢复曲目/进度」的既有链路，重新建立播放
  if (devicesChanged || !prevConnected) {
    log('[PowerMonitor] 设备/连接状态变化，重放音频输出配置', { devicesChanged, prevConnected })
    try {
      await manager.setAudioOutput(manager.getState().audioOutput)
    } catch (e) {
      warn(`[PowerMonitor] 重放音频输出失败: ${e}`)
    }
  }

  // 3) 频谱解码支路：无论设备是否变化都要重启（休眠期子进程掉线，恢复后需重对齐）
  manager.restartSpectrumBridge()

  // 4) 更新设备指纹基线，供下次 resume 比较
  lastDeviceFingerprint = currentFingerprint
}
