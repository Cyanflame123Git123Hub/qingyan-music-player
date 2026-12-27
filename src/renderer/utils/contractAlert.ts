/**
 * contractAlert - 签约到期提醒扫描（纯函数，可单测）
 *
 * 扫描曲库全部歌曲的内嵌 licensingContracts，按 deriveContractStatus 派生
 * 临期（expiring）/ 过期（expired）条目，汇总为可展示的提醒结果。
 *
 * 设计要点（§9.18.3 方案 A 启动扫描）：
 * - 纯内存 O(n)，n < 5000 时 <50ms，无 IPC 开销
 * - 临期 = 到期日前 remindDays 天内；过期 = 已过到期日
 * - 长期有效（endDate 为空）不纳入提醒
 * - 返回命中的歌曲（去重）+ 条目数，供顶部横幅展示
 */

import type { Song, LicensingContract } from '@/types'
import { deriveContractStatus } from '@/types'

export interface ContractAlertResult {
  /** 临期（expiring）条目数 */
  expiringCount: number
  /** 已过期（expired）条目数 */
  expiredCount: number
  /** 命中的歌曲（去重，保留原顺序） */
  songs: Song[]
}

/**
 * 扫描全部歌曲的签约合同，统计临期 + 过期条目。
 *
 * @param songs 全库歌曲（任意可迭代对象：数组或 Map.values()，无需先排序）
 * @param remindDays 提醒提前天数（到期前 N 天标记 expiring）
 * @param now 当前时间（epoch ms，可注入便于单测）
 * @returns 有命中时返回统计与歌曲；无命中返回空结果
 */
export function scanContractAlerts(
  songs: Iterable<Song>,
  remindDays: number,
  now: number,
): ContractAlertResult {
  let expiringCount = 0
  let expiredCount = 0
  const hitSongs: Song[] = []

  for (const song of songs) {
    const contracts: LicensingContract[] = song.licensingContracts ?? []
    if (contracts.length === 0) continue
    let songHit = false
    for (const c of contracts) {
      const status = deriveContractStatus(c, now, remindDays)
      if (status === 'expiring') {
        expiringCount++
        songHit = true
      } else if (status === 'expired') {
        expiredCount++
        songHit = true
      }
    }
    // 一首歌多个合同命中只计入一首歌（遍历天然去重，无需额外 Set）
    if (songHit) hitSongs.push(song)
  }

  return { expiringCount, expiredCount, songs: hitSongs }
}
