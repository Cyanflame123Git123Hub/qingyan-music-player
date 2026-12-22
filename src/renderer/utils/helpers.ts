/**
 * 通用工具函数
 */

/** 判断是否开发环境 */
export function isDev(): boolean {
  return process.env.NODE_ENV === 'development'
}

/**
 * 生产环境静默日志：log/warn 仅开发环境输出，避免调试信息泄露。
 * P1-4：err 保留生产输出（console.error 走 DevTools 控制台 + 主进程取证通道），
 * 否则 App.tsx 的 catch 路径（loadLibrary 失败 / 外部导入失败）在生产静默，
 * 用户侧无任何反馈。
 */
// eslint-disable-next-line no-console -- 仅开发环境生效，生产环境已替换为空函数静默
export const log = isDev() ? console.log : (() => {}) as (...args: unknown[]) => void
export const warn = isDev() ? console.warn : (() => {}) as (...args: unknown[]) => void
export const err = (...args: unknown[]) => {
  console.error(...args)
}

/** 生成唯一 ID */
export function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2)
}

/** 格式化时长 */
export function formatDuration(seconds: number): string {
  if (!seconds || isNaN(seconds)) return '0:00'
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

/** 自定义媒体协议前缀，格式必须与 src/main/media-protocol.ts 的解析逻辑保持一致 */
const LOCAL_MEDIA_URL_PREFIX = 'local-media://media/'

/**
 * 本地文件绝对路径 -> 可在渲染进程加载的 URL。
 *
 * dev 模式下页面来自 http 源，直接给 file:// 会被 Chromium 的 URL 安全校验拦下，
 * 故统一走主进程注册的 local-media:// 协议（主进程侧仍做路径白名单校验）。
 */
export function toMediaUrl(filePath: string): string {
  // 逐段编码：避免路径中的 "/"、"#"、"?" 等破坏 URL 结构
  const segments = filePath.replace(/\\/g, '/').split('/').filter(Boolean)
  return LOCAL_MEDIA_URL_PREFIX + segments.map(encodeURIComponent).join('/')
}

/** 格式化文件大小 */
export function formatFileSize(bytes: number): string {
  if (bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.floor(Math.log(bytes) / Math.log(1024))
  return `${(bytes / Math.pow(1024, i)).toFixed(2)} ${units[Math.min(i, units.length - 1)]}`
}

/** HTML 转义（纯字符串实现，避免每次调用创建 DOM 节点——渲染热路径 GC 友好） */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 防抖 */
export function debounce<T extends (...args: never[]) => unknown>(
  fn: T,
  wait: number
): (...args: Parameters<T>) => void {
  let timer: ReturnType<typeof setTimeout>
  return (...args) => {
    clearTimeout(timer)
    timer = setTimeout(() => fn(...args), wait)
  }
}

/** 节流 */
export function throttle<T extends (...args: never[]) => unknown>(
  fn: T,
  limit: number
): (...args: Parameters<T>) => void {
  let inThrottle = false
  return (...args) => {
    if (!inThrottle) {
      fn(...args)
      inThrottle = true
      setTimeout(() => (inThrottle = false), limit)
    }
  }
}

/** 深拷贝 */
export function deepClone<T>(obj: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(obj)
  }
  return JSON.parse(JSON.stringify(obj))
}

/**
 * 数值钳位到 [min, max]（设置页审核 P2：治理数值输入 onChange 统一收口）。
 * 非有限数值回落 fallback。
 */
export function clampNumber(v: number, min: number, max: number, fallback = min): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  return Math.max(min, Math.min(max, v))
}

export default {
  generateId,
  formatDuration,
  formatFileSize,
  escapeHtml,
  debounce,
  throttle,
  deepClone,
}
