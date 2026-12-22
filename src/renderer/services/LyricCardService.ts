/**
 * LyricCardService - 歌词卡生成记录（IndexedDB / Dexie）
 *
 * 「歌词」页的「歌词卡」tab 展示历史生成记录：每次成功生成卡片写入一条元数据。
 * 记录不保存 PNG（体积大），预览时按记录里的金句 / 配色 / 背景效果重新渲染。
 *
 * 独立 DB（QingyanLyricCardDB）：与曲库 / 歌单解耦，新增记录不改动既有 schema。
 */

import Dexie, { type Table } from 'dexie'
import type { LyricCardRecord } from '@/types'

class LyricCardDatabase extends Dexie {
  cards!: Table<LyricCardRecord, string>

  constructor() {
    super('QingyanLyricCardDB')
    this.version(1).stores({
      cards: '&id, songId, title, createdAt',
    })
  }
}

export class LyricCardService {
  private db: LyricCardDatabase

  constructor() {
    this.db = new LyricCardDatabase()
  }

  async init(): Promise<void> {
    await this.db.open()
  }

  /** 新增一条生成记录（同 id 覆盖） */
  async add(record: LyricCardRecord): Promise<void> {
    await this.init()
    await this.db.cards.put(record)
  }

  /** 全部记录，按生成时间倒序（最新在前） */
  async getAll(): Promise<LyricCardRecord[]> {
    await this.init()
    return this.db.cards.orderBy('createdAt').reverse().toArray()
  }

  async remove(id: string): Promise<void> {
    await this.init()
    await this.db.cards.delete(id)
  }

  async clear(): Promise<void> {
    await this.init()
    await this.db.cards.clear()
  }

  async count(): Promise<number> {
    await this.init()
    return this.db.cards.count()
  }
}

// ============================================================================
// 单例
// ============================================================================

let _service: LyricCardService | null = null

export function getLyricCardService(): LyricCardService {
  if (!_service) _service = new LyricCardService()
  return _service
}

export default LyricCardService
