/**
 * 设置页重扫统一流程守护
 *
 * 部分文件夹扫描失败时仍必须执行 pruneStaleSongs（与旧重扫入口一致），
 * 否则成功扫描目录中的失效条目会残留。
 */
import { describe, it, expect, vi } from 'vitest'
import { rescanLibraryFolders, type RescanLibraryStore } from '@/utils/rescanLibraryFolders'

function createStore(failed: Array<{ folder: string; reason: string }>) {
  const order: string[] = []
  const store: RescanLibraryStore = {
    rescanAllFolders: vi.fn(async () => {
      order.push('rescan')
      return { failed }
    }),
    setError: vi.fn((error: null) => {
      order.push(`setError:${String(error)}`)
    }),
    pruneStaleSongs: vi.fn(async () => {
      order.push('prune')
      return { checked: 0, removed: 0 }
    }),
  }
  return { store, order }
}

describe('rescanLibraryFolders', () => {
  it('部分文件夹失败时仍执行失效条目清理并返回失败明细', async () => {
    const failed = [{ folder: '/music/b', reason: 'EACCES' }]
    const { store, order } = createStore(failed)

    const result = await rescanLibraryFolders(store, ['/music/a', '/music/b'])

    expect(store.rescanAllFolders).toHaveBeenCalledWith(['/music/a', '/music/b'])
    expect(store.pruneStaleSongs).toHaveBeenCalledTimes(1)
    expect(store.setError).toHaveBeenCalledWith(null)
    expect(order).toEqual(['rescan', 'setError:null', 'prune'])
    expect(result.failed).toEqual(failed)
  })

  it('全部成功时同样清理并返回空失败列表', async () => {
    const { store } = createStore([])
    const result = await rescanLibraryFolders(store, ['/music/a'])
    expect(store.pruneStaleSongs).toHaveBeenCalledTimes(1)
    expect(result.failed).toEqual([])
  })
})
