/**
 * mpv JSON IPC 客户端（E0.1）
 *
 * 官方 mpv 通过 --input-ipc-server 暴露每行一个 JSON 对象的双向管道：
 * - 命令：{ "command": [...], "request_id": n } → { "error": "success", "request_id": n, "data": ... }
 * - 事件：{ "event": "property-change", "name": "time-pos", "data": 12.3 }
 *
 * 本模块负责连接重试、JSON 行分帧、请求/响应配对与超时，不依赖 Electron，
 * 可独立单测（通过注入 IpcTransport 驱动虚拟消息流）。
 */

import { randomBytes } from 'crypto'
import { tmpdir } from 'os'
import { join } from 'path'
import { createConnection, type Socket } from 'net'

/** mpv IPC 事件（只列 E0.1 关注的核心字段，其余字段透传） */
export interface MpvIpcEvent {
  event: string
  name?: string
  data?: unknown
  reason?: string
  error?: string
  [key: string]: unknown
}

/** 可注入的底层传输，便于单测替换真实 net.Socket */
export interface IpcTransport {
  ready(): Promise<void>
  write(chunk: string): void
  onData(listener: (chunk: string) => void): () => void
  onClose(listener: () => void): () => void
  onError(listener: (err: Error) => void): () => void
  close(): void
}

/** 命令响应超时（毫秒）；mpv 本地命令通常 < 10ms，2s 足够覆盖卡顿 */
const COMMAND_TIMEOUT_MS = 2000
/** 连接重试次数与间隔（mpv 启动后 socket 就绪存在几十毫秒窗口） */
const CONNECT_RETRIES = 25
const CONNECT_INTERVAL_MS = 80

/** 生成 mpv IPC 端点：Windows 用命名管道，Unix 用临时目录 socket */
export function createIpcEndpoint(): string {
  const token = randomBytes(6).toString('hex')
  if (process.platform === 'win32') return `\\\\.\\pipe\\qingyan-mpv-${process.pid}-${token}`
  return join(tmpdir(), `qingyan-mpv-${process.pid}-${token}.sock`)
}

/** 基于 Node net.Socket 的默认传输 */
export class SocketIpcTransport implements IpcTransport {
  private socket: Socket
  private readyPromise: Promise<void>

  constructor(endpoint: string) {
    this.socket = createConnection(endpoint)
    this.socket.setEncoding('utf8')
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.socket.once('connect', resolve)
      this.socket.once('error', reject)
    })
  }

  ready(): Promise<void> {
    return this.readyPromise
  }

  write(chunk: string): void {
    this.socket.write(chunk)
  }

  onData(listener: (chunk: string) => void): () => void {
    const handler = (chunk: string | Buffer): void => listener(String(chunk))
    this.socket.on('data', handler)
    return () => this.socket.off('data', handler)
  }

  onClose(listener: () => void): () => void {
    this.socket.on('close', listener)
    return () => this.socket.off('close', listener)
  }

  onError(listener: (err: Error) => void): () => void {
    this.socket.on('error', listener)
    return () => this.socket.off('error', listener)
  }

  close(): void {
    this.socket.destroy()
  }
}

interface PendingRequest {
  resolve: (data: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class MpvIpcClient {
  private transport: IpcTransport | null = null
  private requestId = 0
  private pending = new Map<number, PendingRequest>()
  private unsubscribers: Array<() => void> = []
  private eventListeners = new Set<(event: MpvIpcEvent) => void>()
  private closeListeners = new Set<() => void>()
  private lineBuffer = ''
  private closed = false

  constructor(private readonly transportFactory: (endpoint: string) => IpcTransport = (ep) => new SocketIpcTransport(ep)) {}

  /** 连接 mpv IPC 端点，失败时按固定间隔重试 */
  async connect(endpoint: string): Promise<void> {
    let lastError: Error | null = null
    for (let attempt = 0; attempt < CONNECT_RETRIES; attempt++) {
      if (this.closed) throw new Error('MpvIpcClient 已关闭')
      const transport = this.transportFactory(endpoint)
      try {
        await transport.ready()
        this.attachTransport(transport)
        return
      } catch (err) {
        transport.close()
        lastError = err instanceof Error ? err : new Error(String(err))
        await new Promise((r) => setTimeout(r, CONNECT_INTERVAL_MS))
      }
    }
    throw lastError ?? new Error('无法连接 mpv IPC')
  }

  private attachTransport(transport: IpcTransport): void {
    this.transport = transport
    this.unsubscribers.push(
      transport.onData((chunk) => this.handleChunk(chunk)),
      transport.onClose(() => this.handleClose()),
      transport.onError(() => this.handleClose()),
    )
  }

  /** 注入已就绪的传输（单测用，跳过连接重试） */
  attach(transport: IpcTransport): void {
    this.closed = false
    this.attachTransport(transport)
  }

  private handleChunk(chunk: string): void {
    this.lineBuffer += chunk
    let idx = this.lineBuffer.indexOf('\n')
    while (idx >= 0) {
      const line = this.lineBuffer.slice(0, idx).trim()
      this.lineBuffer = this.lineBuffer.slice(idx + 1)
      if (line) this.dispatchLine(line)
      idx = this.lineBuffer.indexOf('\n')
    }
  }

  private dispatchLine(line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    } catch {
      return // mpv 日志行或非 JSON 输出，忽略
    }
    if (typeof msg.request_id === 'number' && this.pending.has(msg.request_id)) {
      const req = this.pending.get(msg.request_id)!
      this.pending.delete(msg.request_id)
      clearTimeout(req.timer)
      if (msg.error === 'success' || msg.error === undefined) req.resolve(msg.data)
      else req.reject(new Error(`mpv 命令失败: ${String(msg.error)} (${line})`))
      return
    }
    if (typeof msg.event === 'string') {
      const event = msg as unknown as MpvIpcEvent
      for (const listener of this.eventListeners) {
        try {
          listener(event)
        } catch {
          // 单个订阅者异常不阻断 IPC 事件分发
        }
      }
    }
  }

  private handleClose(): void {
    if (this.closed) return
    this.closed = true
    for (const [, req] of this.pending) {
      clearTimeout(req.timer)
      req.reject(new Error('mpv IPC 连接已断开'))
    }
    this.pending.clear()
    for (const listener of this.closeListeners) {
      try {
        listener()
      } catch {
        // 同上，异常隔离
      }
    }
  }

  /** 发送 mpv 命令，返回 data 字段 */
  command(args: unknown[]): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.transport || this.closed) {
        reject(new Error('mpv IPC 未连接'))
        return
      }
      const id = ++this.requestId
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`mpv 命令超时: ${args.join(' ')}`))
      }, COMMAND_TIMEOUT_MS)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.transport.write(JSON.stringify({ command: args, request_id: id }) + '\n')
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  onEvent(listener: (event: MpvIpcEvent) => void): () => void {
    this.eventListeners.add(listener)
    return () => this.eventListeners.delete(listener)
  }

  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  close(): void {
    this.unsubscribers.forEach((u) => u())
    this.unsubscribers = []
    this.handleClose()
    this.transport?.close()
    this.transport = null
  }
}
