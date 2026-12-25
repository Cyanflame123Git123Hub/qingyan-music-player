/**
 * 主进程启动分段计时（单一真源）
 *
 * 记录 performance.now() 相对毫秒，覆盖 asar 模块加载 / whenReady / 授权根载入 /
 * IPC 注册 / 窗口创建 / 首帧加载 / 监控调度，供启动卡顿时定位耗时段落。
 *
 * 落盘由 runtime.startupLog 负责（生产环境同样写入 main-YYYY-MM-DD.log 的 [STARTUP] 行），
 * 避免 log 生产静默导致计时数据全部丢失；index.ts 与 windows.ts 共用本模块，
 * 不再各自维护一套计时器。
 */

const STARTUP_T0 = performance.now()
const startupMarks: Record<string, number> = {}

export function startupMark(name: string): void {
  startupMarks[name] = Math.round(performance.now() - STARTUP_T0)
}

export function startupSummary(): string {
  return Object.entries(startupMarks).map(([k, v]) => `${k}=${v}ms`).join(' ')
}

// 模块加载即首锚点：早于 app ready 与任何窗口创建
startupMark('moduleLoaded')
