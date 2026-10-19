/**
 * 版本号并发控制（乐观锁 / CAS）
 *
 * 所有数据变更都携带客户端读取到的 version：
 *   expectedVersion === 当前持久化 version  → 允许写入，version + 1
 *   不相等                                  → 抛 VersionConflictError，由上层重读后重试
 *
 * 同一实体的读-比较-写通过 KeyedMutex 串行化，消除同一进程内两次并发操作
 * 在 get 与 update 之间交错、同时通过版本比较的窗口。
 */

import type { VersionedEntity } from '@/types/governance'

export class VersionConflictError extends Error {
  readonly code = 'VERSION_CONFLICT'
  readonly entity: VersionedEntity
  readonly entityId: string
  readonly expected: number
  readonly actual: number

  constructor(entity: VersionedEntity, entityId: string, expected: number, actual: number) {
    super(
      `${entity} ${entityId} 版本冲突：期望 v${expected}，当前 v${actual}（数据已被其他操作修改）`,
    )
    this.name = 'VersionConflictError'
    this.entity = entity
    this.entityId = entityId
    this.expected = expected
    this.actual = actual
  }
}

/** 读取实体版本；历史数据没有 version 字段时视为 v1 */
export function entityVersion(value: { version?: unknown } | null | undefined): number {
  const raw = value?.version
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.floor(raw)
  return 1
}

/**
 * 校验期望版本。
 * expected 为 undefined 时视为调用方未启用版本校验（兼容旧调用 / 内部恢复路径）。
 */
export function assertEntityVersion(
  entity: VersionedEntity,
  entityId: string,
  expected: number | undefined,
  actual: number,
): void {
  if (expected === undefined) return
  if (!Number.isFinite(expected) || Math.floor(expected) !== actual) {
    throw new VersionConflictError(entity, entityId, Math.floor(expected), actual)
  }
}

/**
 * 按 key 串行化的互斥队列。
 * 任务抛错不会污染后续任务（前一个 Promise 的结果被吞掉，仅用于排队）。
 */
export class KeyedMutex {
  private chains = new Map<string, Promise<unknown>>()

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(key) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(task)
    this.chains.set(key, next)
    return next.finally(() => {
      if (this.chains.get(key) === next) this.chains.delete(key)
    })
  }

  /** 仅供测试：清空排队状态 */
  reset(): void {
    this.chains.clear()
  }
}

/** 进程内共享的实体锁表 */
export const entityMutex = new KeyedMutex()
