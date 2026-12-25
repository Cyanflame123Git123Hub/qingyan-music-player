/**
 * LibraryView - 音乐库视图
 */

import React, { useRef, useEffect, useLayoutEffect, useMemo, useState, useDeferredValue, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useLibraryStore, selectSortedSongs } from '@/stores/libraryStore'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'
import { DEFAULT_LIBRARY_COLUMNS, LIBRARY_COLUMN_DEFS, resolveLibraryColumns, toggleLibraryColumn } from '@/utils/libraryColumns'
import { applyLibrarySort } from '@/utils/librarySort'
import type { LibrarySort } from '@/types/api'
import { filterSongs, deriveFilterOptions, deriveFolderOptions, activeFilterCount, matchSongQuery } from '@/utils/libraryFilter'
import type { LibraryFilter, FolderFilterOption } from '@/utils/libraryFilter'
import { formatDuration } from '@/utils/helpers'
import { computeAnchoredPosition } from '@/utils/popoverPosition'
import { ROW_HEIGHT, OVERSCAN, computeVirtualWindow } from '@/utils/virtualScroll'
// 保留导出：兼容既有测试与外部引用
export { ROW_HEIGHT, OVERSCAN, computeVirtualWindow }
import type { Song } from '@/types'
import { SongDetailView } from './SongDetailView'
import { SongDetailPanel } from './SongDetailPanel'
import { LibrarySettingsPanel } from './LibrarySettingsPanel'
import { SongContextMenu } from '@/components/SongContextMenu'
import { useEscapeClose } from '@/hooks/useEscapeClose'
import { Icon } from '@/components/Icon'
import { EmptyState } from '@/components/EmptyState'
import { StatusBanner } from '@/components/StatusBanner'
import { LazyCover } from '@/components/LazyCover'



/** 虚拟滚动占位行单元格：不能有 padding/border，否则占位行会被撑高 */
const spacerCellStyle: React.CSSProperties = { padding: 0, border: 'none' }

/**
 * 播放曲库中的第 index 首。
 *
 * 队列与当前歌曲必须同时设置：play() 读取的是 audioStore.currentSong，
 * 只调 setQueue 时 play() 会在无 currentSong 时直接返回（点了没反应），
 * 已有歌曲时则会播成上一首。
 */
export function playFromLibrary(songs: Song[], index: number): void {
  if (songs.length === 0) return
  const idx = Math.min(Math.max(0, index), songs.length - 1)
  useQueueStore.getState().setQueue(songs, idx)
  useAudioStore.getState().setSong(songs[idx])
  void useAudioStore.getState().play()
}

export function LibraryView({ simple = false }: { simple?: boolean } = {}) {
  const songs = useLibraryStore((s) => s.songs)
  // 失效条目 id（文件已不存在）：行内标注「文件缺失」，右键可单条移除
  const staleIds = useLibraryStore((s) => s.staleIds)
  const isLoading = useLibraryStore((s) => s.isLoading)
  const scanProgress = useLibraryStore((s) => s.scanProgress)
  const error = useLibraryStore((s) => s.error)
  const musicFolders = useSettingsStore((s) => s.musicFolders)
  // B-3：自定义显示列（序号 / 标题 / 时长 / 操作固定；年份、流派默认隐藏）
  const libraryColumns = useSettingsStore((s) => s.libraryColumns)
  // R9：列表排序偏好（标题默认；时长 / 加入时间点击表头切换升降序，持久化到设置）
  const librarySort = useSettingsStore((s) => s.librarySort)
  const updateSetting = useSettingsStore((s) => s.updateSetting)
  const columnDefs = useMemo(() => resolveLibraryColumns(libraryColumns), [libraryColumns])
  /** 列数：序号 + 标题 + 自选列 + 时长 + 操作（虚拟滚动占位行 colSpan 必须同步） */
  const totalColumns = 4 + columnDefs.length

  // R9：表头排序点击：同列再点翻转方向；新列切到该列默认方向（标题升序，数值列降序）
  const toggleSort = (key: LibrarySort['key']) => {
    if (librarySort.key === key) {
      updateSetting('librarySort', { key, dir: librarySort.dir === 'asc' ? 'desc' : 'asc' })
    } else {
      updateSetting('librarySort', { key, dir: key === 'title' ? 'asc' : 'desc' })
    }
  }
  /** 表头排序按钮：当前激活列显示方向箭头，未激活列中性图标 */
  const sortHeaderButton = (key: LibrarySort['key'], label: string) => {
    const active = librarySort.key === key
    return (
      <button
        type="button"
        onClick={() => toggleSort(key)}
        title={active
          ? `按${label}排序：${librarySort.dir === 'asc' ? '升序' : '降序'}（点击翻转）`
          : `按${label}排序`}
        aria-label={`按${label}排序`}
        aria-pressed={active}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 4,
          border: 'none', background: 'transparent', cursor: 'pointer',
          color: active ? 'var(--accent)' : 'inherit',
          font: 'inherit', letterSpacing: 'inherit',
          padding: '2px 4px', borderRadius: 4,
          transition: 'color var(--transition-fast), background var(--transition-fast)',
        }}
        onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'var(--glass-hover)' }}
        onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
      >
        {label}
        <Icon name={active ? (librarySort.dir === 'asc' ? 'ArrowUp' : 'ArrowDown') : 'ArrowUpDown'} size="xs" />
      </button>
    )
  }
  const [showColumnMenu, setShowColumnMenu] = useState(false)
  // 列自定义浮层：挂载到 body（position: fixed + 视口定位），避免被标题栏/列表容器裁剪
  const columnBtnRef = useRef<HTMLButtonElement>(null)
  const columnMenuRef = useRef<HTMLDivElement>(null)
  const [columnMenuPos, setColumnMenuPos] = useState<{ left: number; top: number } | null>(null)
  // 与歌曲右键菜单同口径：Esc 可关闭浮层（未打开时不注册回调）
  useEscapeClose(showColumnMenu ? () => setShowColumnMenu(false) : null)
  // 打开后按按钮与浮层实际尺寸计算视口坐标；列勾选变化导致高度变化时重新定位
  useLayoutEffect(() => {
    if (!showColumnMenu) return
    const btn = columnBtnRef.current
    const menu = columnMenuRef.current
    if (!btn || !menu) return
    const menuRect = menu.getBoundingClientRect()
    const computed = computeAnchoredPosition(
      btn.getBoundingClientRect(),
      { width: menuRect.width, height: menuRect.height },
      { width: window.innerWidth, height: window.innerHeight },
    )
    setColumnMenuPos((prev) => (prev && prev.left === computed.left && prev.top === computed.top ? prev : { left: computed.left, top: computed.top }))
  }, [showColumnMenu, libraryColumns])
  // 正在播放的歌曲信息（用于音乐库快速定位 + 播放按钮同步状态）
  const currentSong = useAudioStore((s) => s.currentSong)
  const isPlaying = useAudioStore((s) => s.isPlaying)
  const togglePlayPause = isPlaying
    ? useAudioStore.getState().pause
    : () => void useAudioStore.getState().play()
  // 行引用映射：songId → DOM 节点（用于定位滚动）
  const rowRefs = useRef(new Map<string, HTMLElement | null>())
  const [detailSong, setDetailSong] = useState<Song | null>(null)
  const [editingSong, setEditingSong] = useState<Song | null>(null)
  /** 歌曲操作菜单（竖三点 / 鼠标右键共用）：null 表示关闭 */
  const [songMenu, setSongMenu] = useState<{ song: Song; x: number; y: number } | null>(null)
  // T16：音乐库专属设置面板开关（重扫/清理失效/去重/重探时长/重置筛选）
  const [showSettings, setShowSettings] = useState(false)
  const [scanning, setScanning] = useState(false)
  // 扫描状态（主进程/设置页触发的扫描同样生效）：扫描期间列表保持可见，只加顶部进度条
  const storeScanning = useLibraryStore((s) => s.scanning)
  const scanScope = useLibraryStore((s) => s.scanScope)
  const scanTraversal = useLibraryStore((s) => s.scanTraversal)
  const busyScanning = scanning || storeScanning
  /** 多目录扫描时的序号前缀：「第 2/5 个文件夹 · 」 */
  const scanScopeLabel = scanScope ? `第 ${scanScope.index}/${scanScope.total} 个文件夹 · ` : ''
  // P1-#8: 部分文件夹扫描失败时，记录失败项（含原因）并报告给用户
  const [rescanErrors, setRescanErrors] = useState<{ folder: string; reason: string }[]>([])
  // P2-#4: 本地控制"是否隐藏 ID3 降级横幅"（store 里的 id3Fallback 是全局最近值，
  // 一旦 > 0 就渲染，本地 dismissed 让用户可以手动关闭，下次扫描若仍有降级会再显示）
  const [id3FallbackDismissed, setId3FallbackDismissed] = useState(false)
  const id3Fallback = useLibraryStore((s) => s.id3Fallback)
  // P2-#6: 最近一次扫描结果（已扫过 / 本次新增），null 表示尚无结果
  const scanResult = useLibraryStore((s) => s.scanResult)
  // 用户手动关闭后，若 store 里 id3Fallback 再次变化（如新扫描又出现降级），重新显示
  // 仅在 0 → 非 0 转换时重置 dismissed；持续非 0 时不重置（避免关闭后立刻重显）
  const prevId3FallbackRef = useRef(0)
  React.useEffect(() => {
    if (id3Fallback > 0 && prevId3FallbackRef.current === 0) {
      setId3FallbackDismissed(false)
    }
    prevId3FallbackRef.current = id3Fallback
  }, [id3Fallback])

  // P2-#6: scanResult 每次扫描完成都是新对象，引用变化时重置 dismissed，让用户看到最新结果
  const [scanResultDismissed, setScanResultDismissed] = useState(false)
  const prevScanResultRef = useRef(scanResult)
  React.useEffect(() => {
    if (scanResult && scanResult !== prevScanResultRef.current) {
      setScanResultDismissed(false)
    }
    prevScanResultRef.current = scanResult
  }, [scanResult])

  // T14：编辑保存后只关面板，不触发全量 loadLibrary。
  // updateSong 是乐观更新（内存 Map + DB 落库均已完成），列表已是最新；
  // 全量重载会先置 isLoading=true 使整表卸载为「加载中...」占位再回来 → 抖动根因。
  const closeEditor = () => { setEditingSong(null) }

  // 详情视图 → 编辑面板：先关详情再打开编辑，避免两层模态叠放造成文字重影
  const openEditorFromDetail = (song: Song) => {
    setDetailSong(null)
    setEditingSong(song)
  }

  // 详情视图播放：以当前筛选列表为队列上下文，保证「下一首」顺序一致
  const playSongFromDetail = (song: Song) => {
    const idx = visibleList.findIndex((s) => s.path === song.path)
    playFromLibrary(idx >= 0 ? visibleList : [song], idx >= 0 ? idx : 0)
  }

  // 增量排序（selectSortedSongs）：扫描期每批只重定位变动条目，不再全库重排
  const songList = useMemo(() => selectSortedSongs(songs), [songs])

  // R9：用户排序维度。title 复用增量缓存的标题序（升序零成本，降序廉价反转）；
  // duration / addedAt 在标题序基础上做一次稳定重排（缺值排末尾，同级标题序兜底）
  const sortedSongList = useMemo(() => applyLibrarySort(songList, librarySort), [songList, librarySort])

  // T15：详细筛选——在排序全量列表上按 uiStore.libraryFilter 过滤（AND 语义）。
  // 虚拟滚动 / 行渲染 / 播放队列 / 定位索引全部基于筛选后的 visibleList。
  const libraryFilter = useUIStore((s) => s.libraryFilter)
  const setLibraryFilter = useUIStore((s) => s.setLibraryFilter)
  const resetLibraryFilter = useUIStore((s) => s.resetLibraryFilter)
  // T-搜索优化：叠加全局搜索（uiStore.searchQuery），与筛选 AND 结合——
  // 音乐库页首次拥有搜索能力，全局搜索词在音乐库页不再失效。
  // useDeferredValue 把搜索词与输入解耦，keystroke 不触发全表重算（与播放页同口径）。
  const searchQuery = useUIStore((s) => s.searchQuery)
  const setSearchQuery = useUIStore((s) => s.setSearchQuery)
  const locateCurrentSongRequest = useUIStore((s) => s.locateCurrentSongRequest)
  const deferredQuery = useDeferredValue(searchQuery)
  // 极简模式忽略详细筛选：筛选条被隐藏后用户无清除入口，若沿用上次筛选会看到
  // 「缺了一批歌且无法恢复」的列表；极简模式固定展示完整曲库
  // L3：歌词真实存在性（曲库级缓存，供「有/无歌词」筛选按磁盘文件判定）
  const lyricExistence = useLibraryStore((s) => s.lyricExistence)
  // 歌曲集合变化（扫描入库 / 删除 / 关联歌词）后延迟刷新存在性；服务层按候选路径缓存，
  // 已探测路径不再重复 IPC，避免每批扫描都全库重探
  useEffect(() => {
    const timer = window.setTimeout(() => { void useLibraryStore.getState().refreshLyricExistence() }, 300)
    return () => window.clearTimeout(timer)
  }, [songs])
  const filteredList = useMemo(
    () => filterSongs(
      sortedSongList,
      simple ? {} : libraryFilter,
      simple ? [] : musicFolders,
      (s) => lyricExistence.get(s.id)?.status,
    ),
    [sortedSongList, libraryFilter, simple, musicFolders, lyricExistence],
  )
  const visibleList = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase()
    if (!q) return filteredList
    return filteredList.filter((s) => matchSongQuery(s, q))
  }, [filteredList, deferredQuery])
  // 筛选选项（格式 / 艺术家 / 流派 / 发行公司 / 年份）属低优先级派生：扫描期 songs
  // 每 200ms 变一次，同步重算要对每组去重结果做 localeCompare 排序，与列表刷新争抢
  // 主线程。useDeferredValue 让 React 跳过中间帧、只在空闲时补算，选项晚一拍无影响。
  const filterOptionsSource = useDeferredValue(songList)
  const filterOptions = useMemo(() => deriveFilterOptions(filterOptionsSource), [filterOptionsSource])
  // 文件夹筛选选项：按设置里的音乐文件夹归组统计（未归属的归「其他导入」）
  const folderOptions = useMemo(
    () => deriveFolderOptions(filterOptionsSource, musicFolders),
    [filterOptionsSource, musicFolders],
  )

  // ===== 虚拟滚动：只渲染可视区 ± OVERSCAN 行 =====
  // 曲目上千时，整表一次性挂载会在主线程上阻塞数百毫秒到数秒（并占用数百 MB），
  // 实测 5000 行为约 2.9s / +720MB，故改为按滚动位置窗口化渲染。
  const scrollRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  const pendingScrollTop = useRef(0)
  const rafId = useRef<number | null>(null)
  const hasSongs = visibleList.length > 0

  // 可视区高度：容器尺寸随窗口/播放栏变化，用 ResizeObserver 跟随
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = () => setViewportHeight(el.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasSongs])

  const [locateFlash, setLocateFlash] = useState(false)
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastLocateRequestRef = useRef(0)
  const pendingLocateRef = useRef(false)
  useEffect(() => () => {
    if (rafId.current !== null) cancelAnimationFrame(rafId.current)
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
  }, [])

  // 筛选条件或排序维度 / 方向变化时回到列表顶部（合并为同一 effect，
  // 避免排序回顶 effect 早于 pendingScrollTop / rafId 声明触发 React Hooks immutability）
  // 封面定位清除筛选后的接续定位期间跳过回顶，避免与定位滚动竞争
  useEffect(() => {
    if (pendingLocateRef.current) return
    pendingScrollTop.current = 0
    if (rafId.current !== null) cancelAnimationFrame(rafId.current)
    rafId.current = requestAnimationFrame(() => {
      rafId.current = null
      setScrollTop(0)
    })
  }, [libraryFilter, librarySort.key, librarySort.dir])

  // 滚动用 rAF 合并、最新值胜出：一帧内多次滚动只触发一次重渲染
  const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
    pendingScrollTop.current = event.currentTarget.scrollTop
    if (rafId.current !== null) return
    rafId.current = requestAnimationFrame(() => {
      rafId.current = null
      setScrollTop(pendingScrollTop.current)
    })
  }

  const { start, end, topPad, bottomPad } = computeVirtualWindow(
    scrollTop,
    viewportHeight,
    visibleList.length
  )

  // 当前正在播放的歌曲在筛选后列表中的索引（-1 表示未找到或被筛选排除）
  const playingIndex = useMemo(() => {
    if (!currentSong) return -1
    return visibleList.findIndex((s) => s.id === currentSong.id || s.path === currentSong.path)
  }, [currentSong, visibleList])

  const isCurrentSongInView = playingIndex >= 0 && playingIndex >= start && playingIndex < end

  // 悬浮定位 FAB 显隐：有当前歌曲且目标行不在可视窗口内时显示
  // 直接派生而非 effect + setState，避免额外渲染与 react-hooks/set-state-in-effect
  const showLocateFab = playingIndex >= 0 && !isCurrentSongInView

  // 定位到当前歌曲：同步驱动 DOM 滚动容器的 scrollTop（虚拟列表依赖真实 DOM 滚动位置），
  // 并走 rAF 合并通道回填 React 状态，短暂高亮目标行
  const scrollToCurrentSong = useCallback(() => {
    if (playingIndex < 0) return
    const headerH = scrollRef.current?.querySelector('thead')?.clientHeight ?? 0
    const targetTop = Math.max(0, headerH + playingIndex * ROW_HEIGHT - Math.floor((viewportHeight - ROW_HEIGHT) / 2))
    if (rafId.current !== null) cancelAnimationFrame(rafId.current)
    rafId.current = requestAnimationFrame(() => {
      rafId.current = null
      const el = scrollRef.current
      if (el) el.scrollTop = targetTop
      const actual = el?.scrollTop ?? targetTop
      pendingScrollTop.current = actual
      setScrollTop(actual)
      // 与滚动同帧触发短暂高亮，避免在 effect 内同步 setState
      setLocateFlash(true)
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
      flashTimerRef.current = setTimeout(() => setLocateFlash(false), 1400)
    })
  }, [playingIndex, viewportHeight])

  // 底部封面点击定位：切页由 uiStore.requestLocateCurrentSong 完成，这里负责清除遮挡条件并滚动居中
  useEffect(() => {
    const reqChanged = locateCurrentSongRequest !== lastLocateRequestRef.current
    if (!reqChanged && !pendingLocateRef.current) return
    if (reqChanged) {
      lastLocateRequestRef.current = locateCurrentSongRequest
      if (locateCurrentSongRequest === 0) return
      if (playingIndex < 0) {
        // 当前歌曲被搜索/筛选排除：先清空条件，待 visibleList 更新后再由本 effect 接续定位
        if (searchQuery || activeFilterCount(libraryFilter) > 0) {
          setSearchQuery('')
          resetLibraryFilter()
          pendingLocateRef.current = true
        }
        return
      }
    }
    // 视图刚挂载时 viewportHeight 尚未测量，等 ResizeObserver 回填后再居中
    if (playingIndex < 0 || viewportHeight <= 0) return
    pendingLocateRef.current = false
    scrollToCurrentSong()
  }, [locateCurrentSongRequest, playingIndex, viewportHeight, scrollToCurrentSong, searchQuery, libraryFilter, setSearchQuery, resetLibraryFilter])

  // 全部播放（按筛选后的列表）
  const handlePlayAll = () => {
    playFromLibrary(visibleList, 0)
  }

  // 重新扫描所有音乐文件夹
  const handleRescan = async () => {
    if (musicFolders.length === 0) { alert('请先在设置中添加音乐文件夹'); return }
    setScanning(true)
    setRescanErrors([])
    try {
      // 与设置面板共用同一入口：逐个扫描、单个失败不中断其余文件夹
      const { failed } = await useLibraryStore.getState().rescanAllFolders(musicFolders)
      // 有失败文件夹时：清空 store.error（避免单个错误页面遮蔽汇总横幅），
      // 由 rescanErrors 横幅展示全部失败项及原因；全部成功时清除 error
      if (failed.length > 0) setRescanErrors(failed)
      useLibraryStore.getState().setError(null)
      // 清理已失效的歌曲条目（磁盘文件已改名/删除、目录已移除）。
      // 扫描已把新增 / 变更条目增量写入内存与 IndexedDB，故这里不再整表 loadLibrary：
      // 那样会把列表切回「加载中…」占位并触发全库重排，正是重扫结束瞬间的卡顿来源。
      await useLibraryStore.getState().pruneStaleSongs()
      setDetailSong(null)
      setEditingSong(null)
    } finally { setScanning(false) }
  }

  // T15：全库非空但筛选/搜索后无结果 → 内容区占位（区分搜索与筛选来源）
  // 极简模式不应用详细筛选，计数按 0 处理，不显示无意义的「已筛选 N 项」
  const filterActiveCount = simple ? 0 : activeFilterCount(libraryFilter)
  const hasSearch = searchQuery.trim().length > 0
  const showNoFilterMatch = visibleList.length === 0

  /**
   * 内容区占位：加载 / 错误 / 空库 / 无匹配不再整页替换（旧实现直接 return，
   * 会把标题、统计、搜索、重新扫描、筛选条与扫描横幅一并卸载——空库扫描时
   * 连「取消扫描」都点不到，内容还会被底部播放条压住）。
   * 现在这些状态只是列表容器里的占位，外壳与状态条常驻。
   */
  let content: React.ReactNode = null

  if (isLoading) {
    content = <EmptyState icon="Loader" busy title="加载中…" description="正在读取本地曲库" compact />
  } else if (error) {
    content = (
      <EmptyState
        icon="AlertTriangle"
        tone="error"
        compact
        title={error}
        description="可能是文件夹访问失败或音乐库加载异常"
        actions={[{
          label: '重试加载',
          primary: true,
          onClick: () => {
            const store = useLibraryStore.getState()
            store.setError(null)
            // 先重载 IndexedDB，再走统一重扫入口（单个文件夹失败不中断并汇总原因）
            void store.loadLibrary().then(() => useLibraryStore.getState().rescanAllFolders(musicFolders))
          },
        }]}
      />
    )
  } else if (songList.length === 0) {
    content = (
      <EmptyState
        icon="Library"
        title={storeScanning ? '正在扫描音乐文件夹…' : '音乐库为空'}
        compact={simple}
        description={
          storeScanning
            ? (scanProgress
              ? `已处理 ${scanProgress.done}/${scanProgress.total} 首，新歌会边扫边出现`
              : scanTraversal
                ? `已访问 ${scanTraversal.dirs} 个目录，发现 ${scanTraversal.files} 首音频`
                : '正在遍历文件夹，稍候即可看到曲目')
            : '在设置中添加音乐文件夹后会自动扫描入库'
        }
        actions={
          storeScanning || simple
            ? undefined
            : [{ label: '打开音乐库设置', primary: true, onClick: () => setShowSettings(true) }]
        }
      />
    )
  } else if (showNoFilterMatch) {
    content = (
      <EmptyState
        icon="SearchX"
        title="没有符合条件的歌曲"
        compact={simple}
        description={
          hasSearch
            ? `搜索「${searchQuery.trim()}」+ 筛选 ${filterActiveCount} 项无匹配`
            : `当前筛选 ${filterActiveCount} 项，尝试放宽条件`
        }
        actions={[
          ...(hasSearch ? [{ label: '清除搜索', onClick: () => setSearchQuery('') }] : []),
          ...(filterActiveCount > 0
            ? [{ label: '清除筛选', primary: true, onClick: () => resetLibraryFilter() }]
            : []),
        ]}
      />
    )
  }

  return (
    <>
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden', paddingBottom: 'var(--player-bar-height)', position: 'relative' }}>
        {/* 音乐库背景：微妙的双色晕光（accent 左上方 + 暖色右下方），让列表页更有层次 */}
        <div
          aria-hidden
          style={{
            position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 0,
            background: `radial-gradient(ellipse 60% 50% at 15% 8%, color-mix(in srgb, var(--accent) 10%, transparent) 0%, transparent 55%), radial-gradient(ellipse 45% 35% at 85% 92%, color-mix(in srgb, var(--accent-soft) 7%, transparent) 0%, transparent 55%)`,
          }}
        />
        {/* 悬浮定位按钮：有当前歌曲且不在可视窗口时显示，点击平滑滚动到该行 */}
        {showLocateFab && (
          <button
            onClick={scrollToCurrentSong}
            title={`定位到正在播放：${currentSong?.title ?? ''}`}
            aria-label="定位到正在播放的歌曲"
            style={{
              position: 'absolute',
              right: 20,
              bottom: 20,
              zIndex: 2,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '7px 14px',
              borderRadius: 999,
              border: '1px solid var(--border-accent)',
              background: 'var(--accent)',
              color: 'var(--text-on-accent)',
              fontSize: 'var(--fs-xs)',
              fontWeight: 600,
              cursor: 'pointer',
              boxShadow: 'var(--shadow-accent)',
              transition: 'transform var(--transition-fast), opacity var(--transition-fast)',
            }}
            onMouseEnter={(e) => { e.currentTarget.style.transform = 'translateY(-2px)' }}
            onMouseLeave={(e) => { e.currentTarget.style.transform = 'translateY(0)' }}
          >
            <Icon name="LocateFixed" size="xs" />
            定位正在播放
          </button>
        )}

        <div style={{ position: 'relative', zIndex: 1, height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--border-subtle)',
            flexShrink: 0,
            background: 'var(--glass-subtle)',
            backdropFilter: 'blur(var(--blur-xs))',
            WebkitBackdropFilter: 'blur(var(--blur-xs))',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <span style={{ fontSize: 'var(--fs-lg)', fontWeight: 600 }}>音乐库</span>
          <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
            {filterActiveCount > 0
              ? `${visibleList.length} / ${songList.length} 首（已筛选 ${filterActiveCount} 项）`
              : `${songList.length} 首歌曲`}
          </span>
          {/* T-搜索优化：音乐库搜索框（消费全局 uiStore.searchQuery，与筛选 AND 结合） */}
          <div style={{ position: 'relative', flex: 1, minWidth: 140, maxWidth: 280 }}>
            <Icon name="Search" size="xs" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none' }} />
            <input
              type="text"
              id="library-search-input"
              data-search-input
              className="search-input has-icon"
              placeholder="搜索歌曲 / 歌手 / 专辑…"
              aria-label="搜索音乐库"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{ width: '100%' }}
            />
          </div>
          <div style={{ flex: 1 }} />
          <button
            onClick={handlePlayAll}
            title="全部播放"
            style={{
              display: 'flex', alignItems: 'center', gap: 5,
              padding: '5px 12px', borderRadius: 6,
              border: '1px solid var(--border-glass)',
              background: 'var(--accent)', color: 'var(--text-on-accent)',
              cursor: 'pointer', fontSize: 'var(--fs-sm)', fontWeight: 500,
              transition: 'all var(--transition-fast)',
            }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.opacity = '0.85' }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.opacity = '1' }}
          >
            <Icon name="Play" size="xs" />全部播放
          </button>
          {!simple && (
          <>
          <button
            onClick={handleRescan}
            disabled={busyScanning}
            title="重新扫描音乐文件夹"
            style={{
              display: 'flex', alignItems: 'center', gap: 5,
              padding: '5px 12px', borderRadius: 6,
              border: '1px solid var(--border-glass)',
              background: 'transparent', color: 'var(--text-secondary)',
              cursor: busyScanning ? 'not-allowed' : 'pointer', fontSize: 'var(--fs-sm)',
              transition: 'all var(--transition-fast)', opacity: busyScanning ? 0.6 : 1,
            }}
            onMouseEnter={(e) => { if (!busyScanning) (e.currentTarget as HTMLButtonElement).style.background = 'var(--glass-hover)' }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
          >
            <Icon name={busyScanning ? 'Loader' : 'RefreshCw'} size="xs" />
            {busyScanning ? (scanProgress ? `扫描中 ${scanProgress.done}/${scanProgress.total}` : '扫描中…') : '重新扫描'}
          </button>
          {/* B-3：自定义显示列（列显隐持久化到设置） */}
          <button
            ref={columnBtnRef}
            onClick={() => setShowColumnMenu((v) => !v)}
            title="自定义显示的列"
            aria-label="自定义显示的列"
            aria-haspopup="menu"
            aria-expanded={showColumnMenu}
            style={{
              display: 'flex', alignItems: 'center', gap: 5,
              padding: '5px 12px', borderRadius: 6,
              border: '1px solid var(--border-glass)',
              background: showColumnMenu ? 'var(--glass-hover)' : 'transparent',
              color: 'var(--text-secondary)',
              cursor: 'pointer', fontSize: 'var(--fs-sm)',
              transition: 'all var(--transition-fast)',
            }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'var(--glass-hover)' }}
            onMouseLeave={(e) => {
              if (!showColumnMenu) (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
            }}
          >
            <Icon name="SlidersHorizontal" size="xs" />
            列
          </button>
          {/* L6：浮层挂到 body 做视口定位（fixed），空间不足自动向上翻折，层级与歌曲右键菜单同档（1200） */}
          {showColumnMenu && createPortal(
            <>
              <div
                style={{ position: 'fixed', inset: 0, zIndex: 1199 }}
                onClick={() => setShowColumnMenu(false)}
              />
              <div
                ref={columnMenuRef}
                role="menu"
                aria-label="自定义显示的列"
                style={{
                  position: 'fixed',
                  left: columnMenuPos?.left ?? 0,
                  top: columnMenuPos?.top ?? 0,
                  visibility: columnMenuPos ? 'visible' : 'hidden',
                  zIndex: 1200,
                  width: 190, maxHeight: 340, overflow: 'auto',
                  // 与歌曲右键菜单同款浮层外观（面板色 + md 模糊 + deep 阴影）
                  padding: 6, borderRadius: 10,
                  border: '1px solid var(--border-glass, var(--border-subtle))',
                  background: 'var(--glass-panel, var(--bg-secondary))',
                  backdropFilter: 'blur(var(--blur-md, 12px))',
                  WebkitBackdropFilter: 'blur(var(--blur-md, 12px))',
                  boxShadow: '0 12px 32px var(--shadow-deep)',
                  display: 'flex', flexDirection: 'column', gap: 1,
                }}
              >
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', padding: '2px 6px 6px' }}>
                  标题 / 时长 / 操作固定显示
                </div>
                {LIBRARY_COLUMN_DEFS.map((def) => {
                  const on = libraryColumns.includes(def.key)
                  return (
                    <label
                      key={def.key}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 7,
                        padding: '4px 6px', borderRadius: 6,
                        fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)',
                        cursor: 'pointer',
                      }}
                      onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = 'var(--glass-hover)' }}
                      onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = 'transparent' }}
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => updateSetting('libraryColumns', toggleLibraryColumn(libraryColumns, def.key))}
                        style={{ width: 13, height: 13, accentColor: 'var(--accent)' }}
                      />
                      {def.label}
                    </label>
                  )
                })}
                <button
                  onClick={() => updateSetting('libraryColumns', [...DEFAULT_LIBRARY_COLUMNS])}
                  style={{
                    marginTop: 4, padding: '4px 6px', borderRadius: 6,
                    border: 'none', background: 'transparent',
                    color: 'var(--text-muted)', fontSize: 'var(--fs-xs)',
                    textAlign: 'left', cursor: 'pointer',
                  }}
                >
                  恢复默认（艺术家 + 专辑）
                </button>
              </div>
            </>,
            document.body,
          )}
          {/* T16：音乐库专属设置（重扫/清理/去重/重探时长/重置筛选） */}
          <button
            onClick={() => setShowSettings(true)}
            title="音乐库设置"
            aria-label="音乐库设置"
            style={{
              display: 'flex', alignItems: 'center', gap: 5,
              padding: '5px 12px', borderRadius: 6,
              border: '1px solid var(--border-glass)',
              background: 'transparent', color: 'var(--text-secondary)',
              cursor: 'pointer', fontSize: 'var(--fs-sm)',
              transition: 'all var(--transition-fast)',
            }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'var(--glass-hover)' }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
          >
            <Icon name="Settings" size="xs" />
            设置
          </button>
          </>
          )}
        </div>
        {/* T15：详细筛选条（格式多选下拉/年份/歌词/发行信息/流派/艺术家）；极简模式隐藏 */}
        {!simple && (
          <LibraryFilterBar
            filter={libraryFilter}
            options={filterOptions}
            folderOptions={folderOptions}
            activeCount={filterActiveCount}
            onPatch={setLibraryFilter}
            onReset={resetLibraryFilter}
          />
        )}
        {/* 扫描进行中：不遮挡列表，仅顶部轻量状态条（分批入库，新歌陆续出现）。
            批 2：极简视图同样保留进度与「取消扫描」（用 compact 收敛尺寸）——空库首次扫描时
            用户最需要取消，隐藏它属于功能缺失，不只是样式差异。 */}
        {storeScanning && (
          <StatusBanner
            tone="loading"
            compact={simple}
            action={{ label: '取消扫描', onClick: () => useLibraryStore.getState().cancelScan() }}
          >
            {scanProgress
              ? `${scanScopeLabel}已处理 ${scanProgress.done}/${scanProgress.total} 首（${Math.round((scanProgress.done / Math.max(1, scanProgress.total)) * 100)}%）· 新歌边扫边入库`
              : scanTraversal
                ? `${scanScopeLabel}遍历中：已访问 ${scanTraversal.dirs} 个目录 · 发现 ${scanTraversal.files} 首${
                    scanTraversal.skippedDirs > 0 ? ` · 跳过 ${scanTraversal.skippedDirs} 个系统目录` : ''
                  }${scanTraversal.failedDirs > 0 ? ` · ${scanTraversal.failedDirs} 个目录无法读取` : ''} · ${scanTraversal.currentDir}`
                : `${scanScopeLabel}正在遍历文件夹…`}
          </StatusBanner>
        )}
        {/* P1-#8: 部分文件夹扫描失败 → 内联可关闭横幅（非阻塞，不遮挡列表） */}
        {rescanErrors.length > 0 && (
          <StatusBanner tone="error" compact={simple} onDismiss={() => setRescanErrors([])}>
            {`${rescanErrors.length} 个文件夹扫描失败：${rescanErrors.map((e) => `${e.folder}（${e.reason}）`).join('、')}`}
          </StatusBanner>
        )}
        {/* P2-#6: 扫描结果反馈（已扫过 N 首 / 本次新增 M 首） */}
        {!simple && scanResult && !scanResultDismissed && (
          <StatusBanner
            tone={scanResult.failedDirs > 0 ? 'warning' : scanResult.added > 0 ? 'success' : 'info'}
            onDismiss={() => setScanResultDismissed(true)}
          >
            {scanResult.cancelled
              ? `扫描已取消：已扫过 ${scanResult.existing} 首，本次已入库 ${scanResult.added} 首（保留已入库歌曲）`
              : scanResult.added > 0
                ? `已扫过 ${scanResult.existing} 首，本次新增 ${scanResult.added} 首`
                : `已扫过 ${scanResult.existing} 首，未发现新增歌曲`}
            {scanResult.skippedDirs > 0 ? ` · 跳过 ${scanResult.skippedDirs} 个系统目录` : ''}
            {scanResult.skippedFiles > 0 ? ` · 忽略 ${scanResult.skippedFiles} 个非音频文件` : ''}
            {scanResult.failedDirs > 0
              ? ` · ${scanResult.failedDirs} 个目录无法读取${
                  scanResult.failedPaths.length > 0
                    ? `（${scanResult.failedPaths.join('、')}${scanResult.failedDirs > scanResult.failedPaths.length ? ' 等' : ''}）`
                    : '（详见扫描日志）'
                }`
              : ''}
            {!scanResult.complete && !scanResult.cancelled && scanResult.failedDirs === 0
              ? ' · 本次结果不完整，建议重扫'
              : ''}
          </StatusBanner>
        )}
        {/* P2-#4: ID3 标签降级横幅（部分歌曲只能用文件名推断元数据） */}
        {!simple && id3Fallback > 0 && !id3FallbackDismissed && (
          <StatusBanner tone="warning" onDismiss={() => setId3FallbackDismissed(true)}>
            {`${id3Fallback} 首歌曲标签解析失败，已使用文件名推断元数据`}
          </StatusBanner>
        )}
        <div ref={scrollRef} onScroll={handleScroll} style={{ flex: 1, overflow: 'auto' }}>
          {content ?? (
          <table className="data-table" style={{ minWidth: 860 }}>
            <thead>
              <tr style={{ position: 'sticky', top: 0, background: 'var(--bg-secondary)', zIndex: 1 }}>
                <th style={{ ...thStyle, width: 36, textAlign: 'center' }}></th>
                <th style={{ ...thStyle, minWidth: 160 }}>{sortHeaderButton('title', '标题')}</th>
                {columnDefs.map((def) => (
                  <th
                    key={def.key}
                    style={{
                      ...thStyle,
                      width: def.width,
                      minWidth: def.minWidth,
                      textAlign: def.align ?? 'left',
                    }}
                  >
                    {def.key === 'addedAt'
                      ? sortHeaderButton('addedAt', def.label)
                      : def.label}
                  </th>
                ))}
                <th style={{ ...thStyle, width: 60, textAlign: 'right' }}>{sortHeaderButton('duration', '时长')}</th>
                <th style={{ ...thStyle, width: 56, textAlign: 'center' }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {topPad > 0 && (
                <tr style={{ height: topPad }}>
                  <td colSpan={totalColumns} style={spacerCellStyle} />
                </tr>
              )}
              {visibleList.slice(start, end).map((song, i) => {
                // idx 是筛选后列表内的索引：播放队列取当前筛选集（而非全库），
                // 保证「全部播放 / 下一首」跟随用户筛选范围
                const idx = start + i
                const isCurrent = playingIndex === idx
                const rowRefCb = (el: HTMLElement | null) => {
                  if (el) rowRefs.current.set(song.id, el)
                  else rowRefs.current.delete(song.id)
                }
                return (
                <tr
                  key={song.id}
                  ref={rowRefCb}
                  style={{
                    ...trStyle, height: ROW_HEIGHT,
                    background: isCurrent ? 'var(--accent-light)' : undefined,
                    boxShadow: isCurrent
                      ? (locateFlash
                        ? `inset 3px 0 0 var(--accent), inset 0 0 0 1px var(--accent), 0 0 14px var(--accent-glow)`
                        : 'inset 3px 0 0 var(--accent)')
                      : undefined,
                  }}
                  onContextMenu={(event) => {
                    // 行级右键：与竖三点菜单同一套动作，锚定在鼠标位置
                    event.preventDefault()
                    setSongMenu({ song, x: event.clientX, y: event.clientY })
                  }}
                >
                  <td style={{ ...tdStyle, textAlign: 'center', width: 36 }}>
                    <button
                      onClick={() => {
                        if (isCurrent) togglePlayPause()
                        else playFromLibrary(visibleList, idx)
                      }}
                      title={isCurrent ? (isPlaying ? '暂停' : '继续播放') : `播放 ${song.title}`}
                      aria-label={isCurrent ? (isPlaying ? '暂停' : '继续播放') : `播放 ${song.title}`}
                      style={{
                        background: isCurrent ? 'var(--accent-light)' : 'none',
                        border: 'none', cursor: 'pointer',
                        color: isCurrent ? 'var(--accent)' : 'var(--text-muted)',
                        padding: '2px 4px',
                        borderRadius: 4, fontSize: 'var(--fs-body)', lineHeight: 1,
                        transition: 'color var(--transition-fast), background var(--transition-fast)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                      }}
                      onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--accent)' }}
                      onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = isCurrent ? 'var(--accent)' : 'var(--text-muted)' }}
                    >
                      {/* 正在播放时显示暂停图标 + 跳动声波；已暂停/未选中显示播放图标 */}
                      {isCurrent && isPlaying ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                          <Icon name="Pause" size="sm" />
                          <span style={{ display: 'inline-flex', gap: 1.5, marginLeft: 3, alignItems: 'flex-end', height: 12 }}>
                            {[0, 1, 2].map((n) => (
                              <span
                                key={n}
                                style={{
                                  width: 2, borderRadius: 1, background: 'var(--accent)',
                                  display: 'inline-block',
                                  animation: `qy-eq-bounce 0.9s ${n * 0.18}s ease-in-out infinite alternate`,
                                  height: 6,
                                }}
                              />
                            ))}
                          </span>
                        </span>
                      ) : (
                        <Icon name="Play" size="sm" />
                      )}
                    </button>
                  </td>
                  <td style={{ ...tdStyle, fontWeight: isCurrent ? 600 : 500, color: isCurrent ? 'var(--accent)' : 'var(--text-primary)', maxWidth: 200 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      {song.cover && <LazyCover src={song.cover} alt={song.title} />}
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', color: isCurrent ? 'var(--accent)' : undefined }}>{song.title}</span>
                      {staleIds.has(song.id) && (
                        <span
                          title="磁盘文件已不存在，可在右键菜单中移除该条目"
                          style={{
                            flexShrink: 0,
                            fontSize: 'var(--fs-xs)',
                            padding: '0 6px',
                            borderRadius: 999,
                            border: '1px solid var(--danger, #e5484d)',
                            color: 'var(--danger, #e5484d)',
                          }}
                        >
                          文件缺失
                        </span>
                      )}
                    </div>
                  </td>
                  {columnDefs.map((def) => (
                    <td
                      key={def.key}
                      className={def.width ? 'col-muted' : undefined}
                      style={{
                        ...tdStyle,
                        width: def.width,
                        minWidth: def.minWidth,
                        maxWidth: def.minWidth ? 160 : undefined,
                        textAlign: def.align ?? 'left',
                        // 与原先「艺术家/专辑为次要信息」的口径一致：文本列用次要色，
                        // 正在播放那首的艺术家仍高亮为主色
                        color: def.minWidth
                          ? (def.key === 'artist' && isCurrent ? 'var(--text-primary)' : 'var(--text-secondary)')
                          : undefined,
                      }}
                      title={def.text(song) ?? undefined}
                    >
                      {def.text(song) ?? '—'}
                    </td>
                  ))}
                  <td className="col-muted" style={{ ...tdStyle, textAlign: 'right', width: 56 }}>
                    {formatDuration(song.duration)}
                  </td>
                  <td style={{ ...tdStyle, textAlign: 'center', width: 56 }}>
                    <button
                      onClick={(event) => {
                        // 菜单锚定在按钮右下角，靠近屏幕边缘时由菜单自身夹紧
                        const rect = event.currentTarget.getBoundingClientRect()
                        setSongMenu({ song, x: rect.right - 196, y: rect.bottom + 4 })
                      }}
                      title="更多操作"
                      aria-label={`更多操作 ${song.title}`}
                      aria-haspopup="menu"
                      style={{
                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                        width: 26, height: 26, padding: 0,
                        background: 'none', border: 'none', borderRadius: 6,
                        color: 'var(--text-muted)', cursor: 'pointer',
                        transition: 'background var(--transition-fast), color var(--transition-fast)',
                      }}
                      onMouseEnter={(e) => {
                        const el = e.currentTarget as HTMLButtonElement
                        el.style.background = 'var(--glass-hover)'
                        el.style.color = 'var(--text-primary)'
                      }}
                      onMouseLeave={(e) => {
                        const el = e.currentTarget as HTMLButtonElement
                        el.style.background = 'none'
                        el.style.color = 'var(--text-muted)'
                      }}
                    ><Icon name="MoreVertical" size="sm" /></button>
                  </td>
                </tr>
                )
              })}
              {bottomPad > 0 && (
                <tr style={{ height: bottomPad }}>
                  <td colSpan={totalColumns} style={spacerCellStyle} />
                </tr>
              )}
            </tbody>
          </table>
          )}
        </div>
      </div>
      </div>

      {songMenu && (
        <SongContextMenu
          song={songMenu.song}
          x={songMenu.x}
          y={songMenu.y}
          onClose={() => setSongMenu(null)}
          onEdit={setEditingSong}
          onPlay={playSongFromDetail}
        />
      )}
      {detailSong && (
        <SongDetailView
          song={detailSong}
          onClose={() => setDetailSong(null)}
          onEdit={openEditorFromDetail}
          onPlay={playSongFromDetail}
        />
      )}
      {editingSong && <SongDetailPanel song={editingSong} onClose={closeEditor} />}
      {/* 音乐库设置面板：极简模式下入口隐藏，面板一并不渲染（避免开着面板切到极简后残留） */}
      {showSettings && !simple && <LibrarySettingsPanel onClose={() => setShowSettings(false)} />}
    </>
  )
}

const thStyle: React.CSSProperties = {
  textAlign: 'left',
  color: 'var(--text-muted)',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
  borderBottom: '1px solid var(--border-subtle)',
  whiteSpace: 'nowrap',
}

const trStyle: React.CSSProperties = {
  transition: 'background var(--transition-fast)',
  cursor: 'default',
}

const tdStyle: React.CSSProperties = {
  borderBottom: '1px solid var(--border-subtle)',
  color: 'var(--text-primary)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}

// ============================================================================
// T15：详细筛选条
// ============================================================================

/** 筛选下拉控件：仅保留尺寸差异，配色/边框/焦点态由 index.css 全局 select 规则统一 */
const filterSelectStyle: React.CSSProperties = {
  fontSize: 'var(--fs-xs)',
  maxWidth: 140,
}

/** 筛选项标签样式 */
const filterLabelStyle: React.CSSProperties = {
  fontSize: 'var(--fs-xs)',
  color: 'var(--text-muted)',
  whiteSpace: 'nowrap',
}

/** 数字输入框样式（年份） */
const filterNumberStyle: React.CSSProperties = {
  width: 56,
  background: 'var(--glass-subtle)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 6,
  color: 'var(--text-primary)',
  fontSize: 'var(--fs-xs)',
  padding: '4px 6px',
  outline: 'none',
}

/** 格式筛选固定候选 */
const FORMAT_FILTER_OPTIONS = ['aac', 'flac', 'mp3', 'ogg', 'wav'] as const

/** 格式多选下拉：收敛筛选条占用空间，浮层视口定位避免被标题栏遮挡 */
function FormatMultiSelect({
  selected,
  onPatch,
}: {
  selected: string[]
  onPatch: (patch: Partial<LibraryFilter>) => void
}) {
  const [open, setOpen] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  // 触发按钮与浮层同宽，右边缘对齐；固定宽度避免「全部 / 已选 N 项」切换时筛选条抖动
  const dropdownW = 128
  const panelH = FORMAT_FILTER_OPTIONS.length * 28 + 46

  useEscapeClose(open ? () => setOpen(false) : null)

  const toggle = (fmt: string) => {
    const next = selected.includes(fmt) ? selected.filter((x) => x !== fmt) : [...selected, fmt]
    onPatch({ formats: next.length > 0 ? next : undefined })
  }

  const count = selected.length
  return (
    <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
      <span style={filterLabelStyle}>格式</span>
      <button
        ref={btnRef}
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => {
          if (open) { setOpen(false); return }
          const r = btnRef.current?.getBoundingClientRect()
          if (!r) return
          const p = computeAnchoredPosition(
            { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
            { width: dropdownW, height: panelH },
            { width: window.innerWidth, height: window.innerHeight },
          )
          setPos({ left: p.left, top: p.top })
          setOpen(true)
        }}
        style={{
          display: 'inline-flex', alignItems: 'center', justifyContent: 'space-between', gap: 6,
          width: dropdownW, padding: '4px 9px', borderRadius: 6, fontSize: 'var(--fs-xs)',
          border: `1px solid ${count > 0 ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
          background: count > 0 ? 'var(--accent-light)' : 'var(--glass-subtle)',
          color: count > 0 ? 'var(--accent)' : 'var(--text-secondary)',
          cursor: 'pointer',
        }}
      >
        {count > 0 ? `已选 ${count} 项` : '全部'}
        <span>▾</span>
      </button>
      {open && pos && createPortal(
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 1199 }} onClick={() => setOpen(false)} />
          <div style={{
            position: 'fixed', left: pos.left, top: pos.top, width: dropdownW, zIndex: 1200,
            padding: 6, borderRadius: 10,
            border: '1px solid var(--border-glass, var(--border-subtle))',
            background: 'var(--glass-panel, var(--bg-secondary))',
            backdropFilter: 'blur(var(--blur-md, 12px))',
            WebkitBackdropFilter: 'blur(var(--blur-md, 12px))',
            boxShadow: '0 12px 32px var(--shadow-deep)',
            display: 'flex', flexDirection: 'column', gap: 2,
          }}>
            {FORMAT_FILTER_OPTIONS.map((fmt) => (
              <label key={fmt} style={{
                display: 'flex', alignItems: 'center', gap: 8, padding: '5px 6px',
                borderRadius: 5, cursor: 'pointer', fontSize: 'var(--fs-xs)',
                color: 'var(--text-primary)', textTransform: 'uppercase',
              }}>
                <input
                  type="checkbox"
                  checked={selected.includes(fmt)}
                  onChange={() => toggle(fmt)}
                  style={{ accentColor: 'var(--accent)', width: 13, height: 13 }}
                />
                {fmt}
              </label>
            ))}
            <button
              type="button"
              onClick={() => { onPatch({ formats: undefined }); setOpen(false) }}
              disabled={count === 0}
              style={{
                marginTop: 4, padding: '4px 6px', borderRadius: 5, border: 'none',
                background: 'transparent', color: count > 0 ? 'var(--accent)' : 'var(--text-muted)',
                fontSize: 'var(--fs-xs)', cursor: count > 0 ? 'pointer' : 'default', textAlign: 'left',
              }}
            >
              清除格式筛选
            </button>
          </div>
        </>,
        document.body,
      )}
    </div>
  )
}

interface FilterBarProps {
  filter: LibraryFilter
  options: ReturnType<typeof deriveFilterOptions>
  /** 音乐文件夹选项（含计数）；未配置文件夹时为空数组，不渲染该下拉 */
  folderOptions: FolderFilterOption[]
  activeCount: number
  onPatch: (patch: Partial<LibraryFilter>) => void
  onReset: () => void
}

/** 音乐库详细筛选条：文件夹 / 格式 / 艺术家 / 流派 / 发行公司 / 发行平台 / 年份 / 歌词 */
function LibraryFilterBar({ filter, options, folderOptions, activeCount, onPatch, onReset }: FilterBarProps) {
  return (
    <div
      style={{
        padding: '8px 20px',
        borderBottom: '1px solid var(--border-subtle)',
        display: 'flex',
        flexWrap: 'wrap',
        gap: '8px 12px',
        alignItems: 'center',
        flexShrink: 0,
        background: 'var(--glass-base)',
      }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', fontWeight: 600 }}>
        <Icon name="Filter" size="xs" style={{ color: activeCount > 0 ? 'var(--accent)' : 'var(--text-muted)' }} />
        筛选
      </span>

      {/* 文件夹：只看某个音乐文件夹（含子目录）内的歌曲 */}
      {folderOptions.length > 0 && (
        <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
          <span style={filterLabelStyle}>文件夹</span>
          <select
            value={filter.folder ?? ''}
            onChange={(e) => onPatch({ folder: e.target.value || undefined })}
            style={{ ...filterSelectStyle, maxWidth: 260 }}
            aria-label="筛选音乐文件夹"
            title={filter.folder ?? ''}
          >
            <option value="">全部</option>
            {folderOptions.map((opt) => (
              <option key={opt.folder} value={opt.folder}>
                {opt.label}（{opt.count}）
              </option>
            ))}
          </select>
        </div>
      )}

      {/* 格式：下拉多选（aac / flac / mp3 / ogg / wav） */}
      <FormatMultiSelect selected={filter.formats ?? []} onPatch={onPatch} />

      {/* 艺术家 */}
      {options.artists.length > 0 && (
        <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
          <span style={filterLabelStyle}>艺术家</span>
          <select
            value={filter.artist ?? ''}
            onChange={(e) => onPatch({ artist: e.target.value || undefined })}
            style={filterSelectStyle}
            aria-label="筛选艺术家"
          >
            <option value="">全部</option>
            {options.artists.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
        </div>
      )}

      {/* 流派 */}
      {options.genres.length > 0 && (
        <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
          <span style={filterLabelStyle}>流派</span>
          <select
            value={filter.genre ?? ''}
            onChange={(e) => onPatch({ genre: e.target.value || undefined })}
            style={filterSelectStyle}
            aria-label="筛选流派"
          >
            <option value="">全部</option>
            {options.genres.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
        </div>
      )}

      {/* 发行公司 */}
      {options.releaseCompanies.length > 0 && (
        <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
          <span style={filterLabelStyle}>发行公司</span>
          <select
            value={filter.releaseCompany ?? ''}
            onChange={(e) => onPatch({ releaseCompany: e.target.value || undefined })}
            style={filterSelectStyle}
            aria-label="筛选发行公司"
          >
            <option value="">全部</option>
            {options.releaseCompanies.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
      )}

      {/* 发行平台 */}
      {options.releasePlatforms.length > 0 && (
        <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
          <span style={filterLabelStyle}>发行平台</span>
          <select
            value={filter.releasePlatform ?? ''}
            onChange={(e) => onPatch({ releasePlatform: e.target.value || undefined })}
            style={filterSelectStyle}
            aria-label="筛选发行平台"
          >
            <option value="">全部</option>
            {options.releasePlatforms.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </div>
      )}

      {/* 年份范围 */}
      {options.years.length > 0 && (
        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <span style={filterLabelStyle}>年份</span>
          <input
            type="number"
            placeholder="起"
            value={filter.minYear ?? ''}
            onChange={(e) => onPatch({ minYear: e.target.value ? Number(e.target.value) : undefined })}
            style={filterNumberStyle}
            aria-label="年份起"
          />
          <span style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-xs)' }}>–</span>
          <input
            type="number"
            placeholder="止"
            value={filter.maxYear ?? ''}
            onChange={(e) => onPatch({ maxYear: e.target.value ? Number(e.target.value) : undefined })}
            style={filterNumberStyle}
            aria-label="年份止"
          />
        </div>
      )}

      {/* 歌词 */}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <label title="歌词文件（.lrc / .txt）在磁盘上真实存在" style={{ display: 'inline-flex', gap: 4, alignItems: 'center', fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={filter.hasLyric ?? false}
            onChange={(e) => onPatch({ hasLyric: e.target.checked || undefined, noLyric: e.target.checked ? undefined : filter.noLyric })}
            style={{ width: 13, height: 13, accentColor: 'var(--accent)' }}
          />
          有歌词
        </label>
        <label title="候选歌词文件均不存在；无法推断歌词格式的歌曲（未检测）不计入" style={{ display: 'inline-flex', gap: 4, alignItems: 'center', fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={filter.noLyric ?? false}
            onChange={(e) => onPatch({ noLyric: e.target.checked || undefined, hasLyric: e.target.checked ? undefined : filter.hasLyric })}
            style={{ width: 13, height: 13, accentColor: 'var(--accent)' }}
          />
          无歌词
        </label>
      </div>

      {/* 清除筛选 */}
      {activeCount > 0 && (
        <button
          onClick={onReset}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 4,
            padding: '3px 10px', borderRadius: 6, fontSize: 'var(--fs-xs)',
            border: '1px solid var(--border-accent)', background: 'var(--accent-light)',
            color: 'var(--accent)', cursor: 'pointer',
          }}
        >
          <Icon name="X" size="xs" />
          清除（{activeCount}）
        </button>
      )}
    </div>
  )
}

export default LibraryView
