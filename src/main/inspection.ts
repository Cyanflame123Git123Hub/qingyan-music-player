/**
 * 主进程数据一致性定时巡检（D6）
 *
 * 每 30 分钟向主窗口发送一次巡检请求（inspect:run），由渲染侧运行
 * MusicLibrary.validate 校验后经 inspect:result 通道回传结果；主进程负责：
 * - 将问题逐条写入 warn 日志（同一 songId + 类型 24h 内只记一次，避免告警疲劳）
 * - 孤儿 > 10 或封面失效 > 5 时，向主窗口发送 inspect:alert 触发用户提示
 *
 * 与 fs-watcher 同构：在 ipc.ts 的处理器注册完成后调用 startInspection()，
 * 应用退出时（index.ts will-quit）调用 stopInspection()。
 */

import { ipcMain } from 'electron'
import { state } from './state'
import { warn, safeSend } from './runtime'

/** 巡检周期：30 分钟 */
export const INSPECT_INTERVAL_MS = 30 * 60 * 1000
/** 孤儿条目告警阈值（超过才告警，避免零星问题打扰用户） */
export const ORPHAN_ALERT_THRESHOLD = 10
/** 封面失效告警阈值 */
export const BROKEN_COVER_ALERT_THRESHOLD = 5
/** 同一问题的最小重复上报间隔：24 小时 */
const REPEAT_WINDOW_MS = 24 * 60 * 60 * 1000

interface InspectIssue {
  type: string
  songId: string
  detail: string
}

interface InspectResult {
  ok: boolean
  issues: InspectIssue[]
}

let inspectTimer: ReturnType<typeof setInterval> | null = null
/** 最近上报时间：key = `${type}:${songId}`，用于 24h 去重 */
const lastReportedAt = new Map<string, number>()

/** 运行期类型守卫：渲染侧回传的载荷不可信，仅接受形如 { issues: [...] } 的对象 */
function isInspectResult(value: unknown): value is InspectResult {
  if (!value || typeof value !== 'object') return false
  return Array.isArray((value as { issues?: unknown }).issues)
}

/**
 * 处理渲染侧回传的巡检结果：逐条写 warn 日志（24h 去重），
 * 孤儿 / 封面失效超过阈值时向主窗口发送 inspect:alert。
 */
export function handleInspectResult(result: unknown): void {
  if (!isInspectResult(result) || result.issues.length === 0) return

  const now = Date.now()
  let orphanCount = 0
  let brokenCoverCount = 0
  for (const issue of result.issues) {
    if (issue.type === 'orphan') orphanCount++
    else if (issue.type === 'broken_cover') brokenCoverCount++

    const key = `${issue.type}:${issue.songId}`
    const last = lastReportedAt.get(key)
    if (last !== undefined && now - last < REPEAT_WINDOW_MS) continue
    lastReportedAt.set(key, now)
    warn(`[Inspect] ${issue.type}: ${issue.songId} - ${issue.detail}`)
  }

  if (orphanCount > ORPHAN_ALERT_THRESHOLD || brokenCoverCount > BROKEN_COVER_ALERT_THRESHOLD) {
    safeSend(state.mainWindow?.webContents, 'inspect:alert', result)
  }
}

/**
 * 构建期门控（P1-2）：正式包默认摘除周期性诊断探针。
 *
 * 该常量由 vite define 注入：dev / 测试包为 true（保留巡检脚手架用于排查），
 * 正式发行包为 false（不注册 30min 定时器与 inspect:run / inspect:result 处理器），
 * 避免调试代码进入发布产物。未定义时（如直接 node 运行）回退到按 NODE_ENV 判断，
 * 保持 dev 默认开启。
 */
declare global {
  var __QY_ENABLE_INSPECT__: boolean | undefined
}

function inspectEnabled(): boolean {
  if (typeof __QY_ENABLE_INSPECT__ === 'boolean') return __QY_ENABLE_INSPECT__
  // 回退：dev / 未打包保持开启，打包且无显式开关则关闭
  try {
    // 有意使用 require：主进程产物本身是 CJS，且该分支只在「直接 node 运行 / 未经 vite define
    // 注入」时才会走到（正常构建已注入 __QY_ENABLE_INSPECT__），静态 import electron 会把
    // 依赖提升到模块顶层，破坏该兜底路径的可运行性。
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electronMod = require('electron') as { app: { isPackaged: boolean } }
    if (electronMod.app?.isPackaged) return false
  } catch {
    /* electron 不可用时按 dev 处理 */
  }
  return process.env.NODE_ENV !== 'production'
}

/** 启动定时巡检（幂等）：注册结果处理器 + 30min 周期触发一次 inspect:run */
export function startInspection(): void {
  if (!inspectEnabled()) {
    // 正式包：不启动巡检定时器，也不注册 inspect:result 处理器（探针被摘除）
    return
  }
  if (inspectTimer) return
  ipcMain.handle('inspect:result', (_event, result: unknown) => {
    handleInspectResult(result)
  })
  inspectTimer = setInterval(() => {
    const win = state.mainWindow
    if (!win || win.isDestroyed()) return
    win.webContents.send('inspect:run')
  }, INSPECT_INTERVAL_MS)
  // 允许进程在巡检定时器仍存活时正常退出（避免测试 / 退出阶段被挂起）
  ;(inspectTimer as { unref?: () => void }).unref?.()
}

/** 停止定时巡检（幂等） */
export function stopInspection(): void {
  if (inspectTimer) {
    clearInterval(inspectTimer)
    inspectTimer = null
  }
}

/** 仅供测试：重置模块级状态（定时器 + 24h 去重表） */
export function _resetInspection(): void {
  stopInspection()
  lastReportedAt.clear()
}
