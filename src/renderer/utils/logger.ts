/**
 * Logger - 分级日志工具
 */

export enum LogLevel {
  ERROR = 0,
  WARN = 1,
  INFO = 2,
  DEBUG = 3,
}

export class Logger {
  private readonly namespace: string
  private readonly level: LogLevel
  /** P3-7：按 namespace 缓存实例，避免每次 Logger.get 分配新对象 */
  private static cache = new Map<string, Logger>()

  constructor(namespace: string, level: LogLevel = LogLevel.DEBUG) {
    this.namespace = namespace
    this.level = level
  }

  static get(namespace: string): Logger {
    let inst = Logger.cache.get(namespace)
    if (!inst) {
      inst = new Logger(namespace)
      Logger.cache.set(namespace, inst)
    }
    return inst
  }

  error(message: unknown, ...args: unknown[]): void {
    this._log(LogLevel.ERROR, message, ...args)
  }

  warn(message: unknown, ...args: unknown[]): void {
    this._log(LogLevel.WARN, message, ...args)
  }

  info(message: unknown, ...args: unknown[]): void {
    this._log(LogLevel.INFO, message, ...args)
  }

  debug(message: unknown, ...args: unknown[]): void {
    this._log(LogLevel.DEBUG, message, ...args)
  }

  private _log(level: LogLevel, message: unknown, ...args: unknown[]): void {
    if (level > this.level) return

    const timestamp = new Date().toISOString().substr(11, 12)
    const prefix = `[${timestamp}] [${this.namespace}]`

    switch (level) {
      case LogLevel.ERROR:
        console.error(prefix, message, ...args)
        break
      case LogLevel.WARN:
        console.warn(prefix, message, ...args)
        break
      case LogLevel.INFO:
        // eslint-disable-next-line no-console -- 统一日志器需按级别映射到对应的 console 方法
        console.info(prefix, message, ...args)
        break
      case LogLevel.DEBUG:
        // eslint-disable-next-line no-console -- 同上，DEBUG 级别需输出到 DevTools 控制台
        console.debug(prefix, message, ...args)
        break
    }
  }
}

export const logger = Logger.get('App')
export default Logger
