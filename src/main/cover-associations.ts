/**
 * cover-associations - 封面多图关联纯逻辑（一对多存储模型）
 *
 * 存储结构（covers/associations.json，由 ipc 层负责读写）：
 * {
 *   "version": 1,
 *   "songs": {
 *     "<songId>": { "order": ["file-a.png", "file-b.jpg"], "primary": "file-a.png" }
 *   }
 * }
 *
 * 设计要点：
 * - 一对多：一首歌曲关联多张封面（order = 展示顺序，primary = 默认主封面）；
 * - 单图多歌：同一文件可被多首歌曲引用（共享），冲突场景以 warnings 形式上报，
 *   交由 UI 呈现（各歌曲持有的是独立副本文件，互不影响）；
 * - 专有副本命名：{songId}{ext}（旧单封面）与 {songId}-c{seq}{ext}（批量添加），
 *   级联删除时仅清理「专有副本」且已无任何歌曲引用的文件，图库直传的独立文件保留；
 * - 本模块为纯函数（不依赖 electron），可被单元测试直接覆盖。
 */

export interface CoverAssociationEntry {
  /** 封面文件名（covers 目录内基名，含扩展名），展示顺序 */
  order: string[]
  /** 默认主封面（必须是 order 的成员） */
  primary: string
}

export interface CoverAssociationsIndex {
  version: 1
  songs: Record<string, CoverAssociationEntry>
}

/** 批量添加结果：实际加入的文件名 + 冲突/重复告警 */
export interface AddToSongResult {
  index: CoverAssociationsIndex
  added: string[]
  /** 文件已被其他歌曲关联（共享引用），供 UI 冲突提示 */
  sharedWith: Array<{ file: string; songIds: string[] }>
  /** 文件已在该歌曲的关联中（跳过重复添加） */
  duplicates: string[]
}

/** 级联删除结果：移除关联后不再被任何歌曲引用的「专有副本」文件名 */
export interface CascadeRemoveResult {
  index: CoverAssociationsIndex
  /** 建议删除的文件名（专有副本且零引用） */
  orphanedFiles: string[]
}

export function emptyIndex(): CoverAssociationsIndex {
  return { version: 1, songs: {} }
}

/** 判断索引数据是否形态合法（从磁盘载入时的防线） */
export function isIndexShape(v: unknown): v is CoverAssociationsIndex {
  if (typeof v !== 'object' || v === null) return false
  const idx = v as CoverAssociationsIndex
  if (idx.version !== 1 || typeof idx.songs !== 'object' || idx.songs === null) return false
  for (const entry of Object.values(idx.songs)) {
    if (!Array.isArray(entry.order) || typeof entry.primary !== 'string') return false
    if (!entry.order.every((f) => typeof f === 'string' && f.length > 0)) return false
  }
  return true
}

/**
 * 专有副本判定：文件属于某歌曲的专属拷贝（级联删除的清理范围）。
 * - 旧单封面命名：{songId}{ext}
 * - 批量添加命名：{songId}-c{seq}{ext}
 * 图库直传的独立命名文件不属于任何歌曲专有，级联时保留。
 */
export function isDedicatedCoverFile(file: string, songId: string): boolean {
  if (file === songId || file.startsWith(`${songId}-c`)) return true
  // 带扩展名形态：{songId}.png / {songId}-c2.jpg
  const dot = file.lastIndexOf('.')
  if (dot <= 0) return false
  const base = file.slice(0, dot)
  return base === songId || base.startsWith(`${songId}-c`)
}

/** 生成批量添加的专有副本文件名：{songId}-c{seq}{ext}，seq 单调递增避开已存在文件 */
export function dedicatedFileName(songId: string, ext: string, existing: Set<string>): string {
  let seq = 1
  let name = `${songId}-c${seq}${ext}`
  while (existing.has(name)) {
    seq++
    name = `${songId}-c${seq}${ext}`
  }
  return name
}

/** 查找引用某文件的全部歌曲（ipc 层水合 associatedSongs 使用） */
export function findReferencingSongs(index: CoverAssociationsIndex, file: string): string[] {
  return Object.keys(index.songs).filter((sid) => index.songs[sid].order.includes(file))
}

/**
 * 为歌曲批量添加封面关联（一对多核心）。
 * - files：即将落盘到 covers 目录的文件名（ipc 层已复制完毕）
 * - dedupe：已在 order 中的文件跳过并记入 duplicates
 * - 冲突检测：文件同时被其他歌曲引用时记入 sharedWith（允许共享，UI 提示）
 * - order：新文件追加到尾部（保持可追溯的添加顺序）；primary 缺省取第一张
 */
export function addToSong(
  index: CoverAssociationsIndex,
  songId: string,
  files: string[],
  existingFiles: Set<string>,
): AddToSongResult {
  const entry = index.songs[songId] ?? { order: [], primary: '' }
  const order = [...entry.order]
  const added: string[] = []
  const duplicates: string[] = []
  const sharedWith: Array<{ file: string; songIds: string[] }> = []
  const seen = new Set<string>()

  for (const file of files) {
    if (!file || seen.has(file)) continue
    seen.add(file)
    if (order.includes(file)) {
      duplicates.push(file)
      continue
    }
    // 冲突检测：该文件名（同内容同名的其他歌曲专有副本/图库文件）已关联到其他歌曲
    const others = findReferencingSongs(index, file).filter((sid) => sid !== songId)
    if (others.length > 0) sharedWith.push({ file, songIds: others })
    order.push(file)
    added.push(file)
    // existingFiles 缺席（ipc 复制失败等）不阻断关联登记，展示层会按存在性过滤
    void existingFiles
  }

  const primary = entry.primary && order.includes(entry.primary) ? entry.primary : (order[0] ?? '')
  index.songs[songId] = { order, primary }
  return { index, added, sharedWith, duplicates }
}

/**
 * 将「已存在于 covers 目录」的封面文件关联到歌曲（图库 → 歌曲的反向链路）。
 *
 * 与 addToSong 的区别：不复制文件，直接登记共享引用（同一文件可被多首歌曲使用）。
 * - files：covers 目录内文件名（含扩展名）；不在 existingFiles 中的记入 missing 并跳过
 * - 已在该歌曲 order 中的记入 duplicates 并跳过
 * - 歌曲原本没有主封面时，addToSong 会把首张新增封面设为主封面
 */
export function linkExistingToSong(
  index: CoverAssociationsIndex,
  songId: string,
  files: string[],
  existingFiles: Set<string>,
): AddToSongResult & { missing: string[] } {
  const missing: string[] = []
  const valid: string[] = []
  const seen = new Set<string>()
  for (const file of files) {
    if (!file || seen.has(file)) continue
    seen.add(file)
    if (!existingFiles.has(file)) {
      missing.push(file)
      continue
    }
    valid.push(file)
  }
  const result = addToSong(index, songId, valid, existingFiles)
  return { ...result, missing }
}

/** 从歌曲移除一张封面关联；被移除的是主封面时回落为剩余第一张。返回是否实际移除 */
export function removeFromSong(
  index: CoverAssociationsIndex,
  songId: string,
  file: string,
): { index: CoverAssociationsIndex; removed: boolean } {
  const entry = index.songs[songId]
  if (!entry || !entry.order.includes(file)) return { index, removed: false }
  const order = entry.order.filter((f) => f !== file)
  if (order.length === 0) {
    delete index.songs[songId]
  } else {
    index.songs[songId] = {
      order,
      primary: entry.primary === file ? order[0] : entry.primary,
    }
  }
  return { index, removed: true }
}

/** 设置默认主封面（必须是已关联文件）；非法目标返回 false */
export function setPrimary(
  index: CoverAssociationsIndex,
  songId: string,
  file: string,
): { index: CoverAssociationsIndex; ok: boolean } {
  const entry = index.songs[songId]
  if (!entry || !entry.order.includes(file)) return { index, ok: false }
  index.songs[songId] = { ...entry, primary: file }
  return { index, ok: true }
}

/** 重排歌曲的封面顺序：以传入数组为准，遗漏的已关联文件追加到尾部（不丢失）；
 *  传入中不含任何已关联文件（全未知）时视为无效重排，返回 ok=false */
export function reorderSong(
  index: CoverAssociationsIndex,
  songId: string,
  files: string[],
): { index: CoverAssociationsIndex; ok: boolean } {
  const entry = index.songs[songId]
  if (!entry) return { index, ok: false }
  const known = new Set(entry.order)
  const next: string[] = []
  const seen = new Set<string>()
  let suppliedValid = 0
  for (const f of files) {
    if (!known.has(f) || seen.has(f)) continue
    next.push(f)
    seen.add(f)
    suppliedValid++
  }
  for (const f of entry.order) {
    if (!seen.has(f)) next.push(f)
  }
  if (next.length === 0 || suppliedValid === 0) return { index, ok: false }
  index.songs[songId] = {
    order: next,
    primary: next.includes(entry.primary) ? entry.primary : next[0],
  }
  return { index, ok: true }
}

/**
 * 歌曲删除级联：移除关联条目，并计算「专有副本且零引用」的孤儿文件。
 * orphanedFiles 交由调用方决定是否从磁盘删除（图库共享文件保留）。
 */
export function cascadeRemoveSongs(
  index: CoverAssociationsIndex,
  songIds: string[],
): CascadeRemoveResult {
  const candidates = new Map<string, string[]>() // file → 被删歌曲列表
  for (const songId of songIds) {
    const entry = index.songs[songId]
    if (!entry) continue
    for (const file of entry.order) {
      if (!isDedicatedCoverFile(file, songId)) continue
      const list = candidates.get(file) ?? []
      list.push(songId)
      candidates.set(file, list)
    }
    delete index.songs[songId]
  }
  // 复查：专有副本若被其他存活歌曲引用（共享场景），不算孤儿
  const orphanedFiles: string[] = []
  for (const file of candidates.keys()) {
    if (findReferencingSongs(index, file).length === 0) orphanedFiles.push(file)
  }
  return { index, orphanedFiles }
}

/**
 * 清理失效关联（磁盘文件已删除）：从 order 中剔除缺失文件，主封面回落第一张；
 * order 清空的条目整体移除。返回被剔除的文件名（供日志/统计）。
 */
export function pruneMissingFiles(
  index: CoverAssociationsIndex,
  existingFiles: Set<string>,
): { index: CoverAssociationsIndex; pruned: string[] } {
  const pruned: string[] = []
  for (const [songId, entry] of Object.entries(index.songs)) {
    const kept = entry.order.filter((f) => existingFiles.has(f))
    pruned.push(...entry.order.filter((f) => !existingFiles.has(f)))
    if (kept.length === 0) {
      delete index.songs[songId]
    } else if (kept.length !== entry.order.length || !kept.includes(entry.primary)) {
      index.songs[songId] = {
        order: kept,
        primary: kept.includes(entry.primary) ? entry.primary : kept[0],
      }
    }
  }
  return { index, pruned }
}

/** 解析某歌曲按序的有效封面文件（缺失文件自动剔除，不改动索引） */
export function resolveSongCovers(
  index: CoverAssociationsIndex,
  songId: string,
  existingFiles: Set<string>,
): string[] {
  const entry = index.songs[songId]
  if (!entry) return []
  return entry.order.filter((f) => existingFiles.has(f))
}
