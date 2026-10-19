/**
 * 非阻塞分片执行器
 *
 * 业务约束：单次清理切片的主线程占用不得超过 50ms。
 * 本模块提供：
 * - runChunked：按"时间预算 + 条数上限"双阈值主动让出主线程；
 * - 每个切片记录实际耗时，超预算切片数可被审计；
 * - runWhenIdle：清理任务在浏览器空闲时启动，避免与首帧 / 用户交互争抢。
 *
 * 注意：JS 无法抢占一个已经开始的同步函数，因此调用方的 worker 本身必须保持
 * 轻量（单条记录的纯计算 / 一次异步 IO）；引擎只保证"多条记录之间"不让主线程
 * 连续占用超过预算。
 */

/** 业务硬上限：单个切片 50ms */
export const MAX_SLICE_MS = 50

export interface ChunkedRunOptions {
  /** 单切片预算 ms，默认 50，超过 50 会被夹紧 */
  budgetMs?: number
  /** 单切片最多处理条目数（与时间预算同时生效，任一达到即让出） */
  chunkSize?: number
  /** 可注入时钟，便于测试 */
  now?: () => number
  /** 可注入让出函数，默认 scheduler.yield / setTimeout(0) */
  yieldToMain?: () => Promise<void>
  /** 每个切片结束后的回调（用于观测） */
  onSlice?: (info: { index: number; items: number; elapsedMs: number }) => void
}

export interface ChunkedRunResult {
  processed: number
  slices: number
  maxSliceMs: number
  overBudgetSlices: number
  durationMs: number
}

/** 默认让出主线程：优先使用 setScheduler.yield（无嵌套任务优先级反转） */
export function defaultYieldToMain(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler
  if (scheduler && typeof scheduler.yield === 'function') {
    return scheduler.yield()
  }
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
}

/**
 * 分片执行 items。
 * @example
 * await runChunked(songs, (song) => detect(song), { budgetMs: 50, chunkSize: 100 })
 */
export async function runChunked<T>(
  items: readonly T[],
  worker: (item: T, index: number) => void | Promise<void>,
  options: ChunkedRunOptions = {},
): Promise<ChunkedRunResult> {
  const now = options.now ?? (() => performance.now())
  const yieldToMain = options.yieldToMain ?? defaultYieldToMain
  const budgetMs = Math.min(MAX_SLICE_MS, Math.max(1, options.budgetMs ?? MAX_SLICE_MS))
  const chunkSize = Math.max(1, Math.floor(options.chunkSize ?? Number.MAX_SAFE_INTEGER))

  const startedAt = now()
  if (items.length === 0) {
    return {
      processed: 0,
      slices: 0,
      maxSliceMs: 0,
      overBudgetSlices: 0,
      durationMs: now() - startedAt,
    }
  }

  let sliceStart = startedAt
  let sliceItems = 0
  let slices = 0
  let maxSliceMs = 0
  let overBudgetSlices = 0
  let processed = 0

  const closeSlice = (): void => {
    const elapsed = now() - sliceStart
    if (elapsed > maxSliceMs) maxSliceMs = elapsed
    // 1ms 容差：定时器 / 时钟精度造成的临界抖动不计为违规
    if (elapsed > budgetMs + 1) overBudgetSlices++
    slices++
    options.onSlice?.({ index: slices, items: sliceItems, elapsedMs: elapsed })
  }

  for (let i = 0; i < items.length; i++) {
    // 进入下一条前先检查预算：保证切片不会因"最后一条"而持续膨胀
    if (sliceItems > 0 && (now() - sliceStart >= budgetMs || sliceItems >= chunkSize)) {
      closeSlice()
      await yieldToMain()
      sliceStart = now()
      sliceItems = 0
    }
    await worker(items[i], i)
    processed++
    sliceItems++
  }
  closeSlice()

  return {
    processed,
    slices,
    maxSliceMs,
    overBudgetSlices,
    durationMs: now() - startedAt,
  }
}

/**
 * 在浏览器空闲时执行任务；不支持 requestIdleCallback 的环境退化为 setTimeout。
 * 返回取消函数。
 */
export function runWhenIdle(task: () => void, timeoutMs = 2000): () => void {
  const ric = (
    globalThis as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
  ).requestIdleCallback
  if (typeof ric === 'function') {
    const id = ric(() => task(), { timeout: timeoutMs })
    return () => {
      const cancel = (globalThis as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback
      cancel?.(id)
    }
  }
  const timer = setTimeout(task, Math.min(Math.max(0, timeoutMs), 50))
  return () => clearTimeout(timer)
}
