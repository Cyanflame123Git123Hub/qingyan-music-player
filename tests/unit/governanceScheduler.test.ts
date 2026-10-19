/**
 * 非阻塞分片执行器：预算让出 / 条数让出 / 超预算记录
 */

import { describe, it, expect } from 'vitest'
import { MAX_SLICE_MS, runChunked } from '@/services/governance/scheduler'

describe('runChunked（≤50ms 切片）', () => {
  it('空数组不产生切片', async () => {
    let clock = 0
    const result = await runChunked([], () => {}, { now: () => clock })
    expect(result).toMatchObject({ processed: 0, slices: 0, maxSliceMs: 0, overBudgetSlices: 0 })
  })

  it('处理全部条目，并在时间预算达到时让出主线程', async () => {
    let clock = 0
    let yields = 0
    const processed: number[] = []
    const result = await runChunked(
      [1, 2, 3, 4, 5, 6, 7, 8],
      (item) => {
        processed.push(item)
        clock += 4 // 每条 4ms
      },
      {
        budgetMs: 10,
        now: () => clock,
        yieldToMain: async () => {
          yields++
          clock += 1
        },
      },
    )
    expect(processed).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(result.processed).toBe(8)
    // 10ms 预算 / 每条 4ms → 至少切 2 片
    expect(yields).toBeGreaterThanOrEqual(2)
    expect(result.slices).toBe(yields + 1)
    // 单条 4ms 的粒度内无法抢占：峰值 ≤ 预算 + 单条耗时
    expect(result.maxSliceMs).toBeLessThanOrEqual(10 + 4)
  })

  it('chunkSize 到达即让出，即使时间预算未到', async () => {
    let clock = 0
    let yields = 0
    const result = await runChunked(
      Array.from({ length: 10 }, (_, i) => i),
      () => {
        clock += 1
      },
      {
        budgetMs: 50,
        chunkSize: 3,
        now: () => clock,
        yieldToMain: async () => {
          yields++
        },
      },
    )
    expect(result.processed).toBe(10)
    // 10 条 / 每片 3 条 → 4 片（含最后不足 3 条的一片）→ 3 次让出
    expect(result.slices).toBe(4)
    expect(yields).toBe(3)
  })

  it('单条任务本身超过预算时如实记录超预算切片', async () => {
    let clock = 0
    const result = await runChunked(
      [1, 2],
      () => {
        clock += 8
      },
      {
        budgetMs: 5,
        now: () => clock,
        yieldToMain: async () => {},
      },
    )
    expect(result.maxSliceMs).toBeGreaterThan(0)
    expect(result.overBudgetSlices).toBeGreaterThanOrEqual(1)
  })

  it('预算上限被夹紧到 50ms（业务硬约束）', async () => {
    let clock = 0
    let observedBudget = 0
    await runChunked(
      [1],
      () => {},
      {
        budgetMs: 500,
        now: () => clock,
        onSlice: ({ elapsedMs }) => {
          observedBudget = elapsedMs
        },
      },
    )
    expect(MAX_SLICE_MS).toBe(50)
    expect(observedBudget).toBeLessThanOrEqual(MAX_SLICE_MS)
  })
})
