/**
 * LibraryFilterControls - 音乐库筛选/排序共享控件（L4 + L10）
 *
 * 常规模式（LibraryView 标题行）与极简模式（Titlebar 顶部下拉）共用同一状态源：
 * - 筛选：uiStore.libraryFilter（持久化）
 * - 排序：settingsStore.librarySort（持久化）
 * - 选项：从 libraryStore.songs 延迟派生，避免扫描期反复重算
 */

import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLibraryStore } from '@/stores/libraryStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { deriveFilterOptions, deriveFolderOptions } from '@/utils/libraryFilter'
import type { FolderFilterOption, LibraryFilter } from '@/utils/libraryFilter'
import type { LibrarySort } from '@/types/api'
import { computeAnchoredPosition } from '@/utils/popoverPosition'
import { useEscapeClose } from '@/hooks/useEscapeClose'
import { Icon } from '@/components/Icon'
import { AUDIO_EXTS } from '../../../shared/audio-formats'

/** 模块级缓存：同一曲库/文件夹快照下多个调用方（Titlebar + LibraryView）共享一次派生结果 */
let filterOptionsCache: {
  songs: ReturnType<typeof useLibraryStore.getState>['songs']
  musicFolders: ReturnType<typeof useSettingsStore.getState>['musicFolders']
  filterOptions: ReturnType<typeof deriveFilterOptions>
  folderOptions: FolderFilterOption[]
} | null = null

/** 纯按快照引用缓存派生结果：同输入直接命中，不依赖组件渲染次数 */
function getSharedFilterOptions(
  songs: ReturnType<typeof useLibraryStore.getState>['songs'],
  musicFolders: ReturnType<typeof useSettingsStore.getState>['musicFolders'],
): {
  filterOptions: ReturnType<typeof deriveFilterOptions>
  folderOptions: FolderFilterOption[]
} {
  if (filterOptionsCache && filterOptionsCache.songs === songs && filterOptionsCache.musicFolders === musicFolders) {
    return filterOptionsCache
  }
  // songs 为 Map<string, Song>；选项派生函数接收 Song[]
  const list = Array.from(songs.values())
  const next = {
    songs,
    musicFolders,
    filterOptions: deriveFilterOptions(list),
    folderOptions: deriveFolderOptions(list, musicFolders),
  }
  filterOptionsCache = next
  return next
}

/** 筛选选项派生：扫描期以 useDeferredValue 让出主线程，选项稍晚一拍但列表刷新不卡顿 */
export function useLibraryFilterOptions(): {
  filterOptions: ReturnType<typeof deriveFilterOptions>
  folderOptions: FolderFilterOption[]
} {
  const songs = useLibraryStore((s) => s.songs)
  const musicFolders = useSettingsStore((s) => s.musicFolders)
  const deferredSongs = useDeferredValue(songs)
  const { filterOptions, folderOptions } = useMemo(
    () => getSharedFilterOptions(deferredSongs, musicFolders),
    [deferredSongs, musicFolders],
  )
  return { filterOptions, folderOptions }
}

/** 嵌套在浮层内、但通过 portal 挂到 body 的子浮层标记：外部点击判定需放行 */
const NESTED_POPOVER_SELECTOR = '[data-anchored-popover-child]'

/** 通用视口锚定浮层：fixed 定位、自动翻折、Esc 与点击外部关闭 */
export function AnchoredPopover({
  open,
  anchorRef,
  width,
  height,
  ariaLabel,
  onClose,
  children,
  zIndex = 1200,
}: {
  open: boolean
  anchorRef: React.RefObject<HTMLElement | null>
  width: number
  height: number
  ariaLabel: string
  onClose: () => void
  children: React.ReactNode
  zIndex?: number
}) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  // 开合切换时渲染期重置位置，避免下次打开闪现旧坐标
  const [prevOpen, setPrevOpen] = useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (!open) setPos(null)
  }

  useLayoutEffect(() => {
    if (!open) return
    const anchor = anchorRef.current?.getBoundingClientRect()
    if (!anchor) return
    const p = computeAnchoredPosition(
      { left: anchor.left, right: anchor.right, top: anchor.top, bottom: anchor.bottom },
      { width, height },
      { width: window.innerWidth, height: window.innerHeight },
    )
    let cancelled = false
    // 微任务在浏览器绘制前完成定位，避免在 effect 内同步 setState 触发级联渲染
    queueMicrotask(() => { if (!cancelled) setPos({ left: p.left, top: p.top }) })
    return () => { cancelled = true }
  }, [open, anchorRef, width, height])

  useEffect(() => {
    if (!open) return
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      // 嵌套子浮层（如格式多选下拉）虽通过 portal 挂到 body，仍属于浮层内部
      if ((target as Element | null)?.closest?.(NESTED_POPOVER_SELECTOR)) return
      if (panelRef.current?.contains(target) || anchorRef.current?.contains(target)) return
      onClose()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, anchorRef, onClose])

  if (!open || !pos) return null
  return createPortal(
    <>
      <div style={{ position: 'fixed', inset: 0, zIndex: zIndex - 1 }} onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-label={ariaLabel}
        style={{
          position: 'fixed',
          left: pos.left,
          top: pos.top,
          width,
          maxHeight: '72vh',
          overflow: 'auto',
          zIndex,
          padding: '10px 14px',
          borderRadius: 10,
          border: '1px solid var(--border-glass, var(--border-subtle))',
          background: 'var(--glass-panel, var(--bg-secondary))',
          backdropFilter: 'blur(var(--blur-md, 12px))',
          WebkitBackdropFilter: 'blur(var(--blur-md, 12px))',
          boxShadow: '0 12px 32px var(--shadow-deep)',
          display: 'flex',
          flexWrap: 'wrap',
          gap: '8px 12px',
          alignItems: 'center',
        }}
      >
        {children}
      </div>
    </>,
    document.body,
  )
}

/** 筛选标题栏按钮（带激活计数徽标），常规模式与极简模式共用 */
export function LibraryFilterTriggerButton({
  open,
  activeCount,
  onClick,
  buttonRef,
  compact = false,
}: {
  open: boolean
  activeCount: number
  onClick: () => void
  buttonRef: React.RefObject<HTMLButtonElement>
  compact?: boolean
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onClick}
      title={activeCount > 0 ? `音乐库筛选（已启用 ${activeCount} 项）` : '音乐库筛选'}
      aria-label={activeCount > 0 ? `音乐库筛选（${activeCount}）` : '音乐库筛选'}
      aria-haspopup="dialog"
      aria-expanded={open}
      style={{
        height: compact ? 26 : 28,
        padding: '0 10px',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        border: `1px solid ${activeCount > 0 || open ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
        borderRadius: 6,
        background: activeCount > 0 || open ? 'var(--accent-light)' : 'transparent',
        color: activeCount > 0 || open ? 'var(--accent)' : 'var(--text-secondary)',
        cursor: 'pointer',
        fontSize: compact ? 'var(--fs-xs)' : 'var(--fs-sm)',
        transition: 'all var(--transition-fast)',
      }}
    >
      <Icon name="Filter" size="xs" />
      筛选{activeCount > 0 ? `（${activeCount}）` : ''}
    </button>
  )
}

/** 排序按钮（极简模式标题栏入口；常规模式列头已有三态排序） */
export function LibrarySortTriggerButton({
  open,
  onClick,
  buttonRef,
}: {
  open: boolean
  onClick: () => void
  buttonRef: React.RefObject<HTMLButtonElement>
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onClick}
      title="音乐库排序"
      aria-label="音乐库排序"
      aria-haspopup="dialog"
      aria-expanded={open}
      style={{
        height: 26,
        padding: '0 10px',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        border: `1px solid ${open ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
        borderRadius: 6,
        background: open ? 'var(--accent-light)' : 'transparent',
        color: open ? 'var(--accent)' : 'var(--text-secondary)',
        cursor: 'pointer',
        fontSize: 'var(--fs-xs)',
        transition: 'all var(--transition-fast)',
      }}
    >
      <Icon name="ArrowUpDown" size="xs" />
      排序
    </button>
  )
}

/** 排序三态浮层内容：标题 / 时长 / 加入时间，同键再点翻转方向 */
const SORT_ITEMS: ReadonlyArray<{ key: LibrarySort['key']; label: string }> = [
  { key: 'title', label: '标题' },
  { key: 'duration', label: '时长' },
  { key: 'addedAt', label: '加入时间' },
]

export function LibrarySortContent() {
  const sort = useSettingsStore((s) => s.librarySort)
  const updateSetting = useSettingsStore((s) => s.updateSetting)
  const toggle = (key: LibrarySort['key']) => {
    updateSetting('librarySort', {
      key,
      dir: sort.key === key
        ? (sort.dir === 'asc' ? 'desc' : 'asc')
        : (key === 'title' ? 'asc' : 'desc'),
    })
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, width: '100%' }}>
      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', padding: '2px 6px 6px' }}>
        同项再点翻转升 / 降序
      </div>
      {SORT_ITEMS.map((item) => {
        const active = sort.key === item.key
        return (
          <button
            key={item.key}
            type="button"
            onClick={() => toggle(item.key)}
            aria-pressed={active}
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
              padding: '6px 8px', borderRadius: 6, border: 'none',
              background: active ? 'var(--accent-light)' : 'transparent',
              color: active ? 'var(--accent)' : 'var(--text-primary)',
              cursor: 'pointer', fontSize: 'var(--fs-xs)', textAlign: 'left',
            }}
          >
            <span>{item.label}</span>
            <Icon name={active ? (sort.dir === 'asc' ? 'ArrowUp' : 'ArrowDown') : 'ArrowUpDown'} size="xs" active={active} />
          </button>
        )
      })}
    </div>
  )
}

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

/** 格式筛选项：由扩展名白名单单一真源派生，避免新增格式后筛选项漏掉 */
const FORMAT_FILTER_OPTIONS: readonly string[] = AUDIO_EXTS.map((ext) => ext.slice(1))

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
  // 格式达十余种，浮层高度封顶并在内部滚动，避免超出视口
  const FORMAT_PANEL_MAX_H = 420
  const panelH = Math.min(FORMAT_FILTER_OPTIONS.length * 28 + 46, FORMAT_PANEL_MAX_H)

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
          <div data-anchored-popover-child style={{ position: 'fixed', inset: 0, zIndex: 1199 }} onClick={() => setOpen(false)} />
          <div data-anchored-popover-child style={{
            position: 'fixed', left: pos.left, top: pos.top, width: dropdownW, zIndex: 1200,
            padding: 6, borderRadius: 10,
            border: '1px solid var(--border-glass, var(--border-subtle))',
            background: 'var(--glass-panel, var(--bg-secondary))',
            backdropFilter: 'blur(var(--blur-md, 12px))',
            WebkitBackdropFilter: 'blur(var(--blur-md, 12px))',
            boxShadow: '0 12px 32px var(--shadow-deep)',
            display: 'flex', flexDirection: 'column', gap: 2,
            maxHeight: FORMAT_PANEL_MAX_H, overflowY: 'auto',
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

/** 筛选内容：文件夹 / 格式 / 艺术家 / 流派 / 发行公司 / 发行平台 / 年份 / 歌词 / 清除 */
export function LibraryFilterContent({
  filter,
  options,
  folderOptions,
  activeCount,
  onPatch,
  onReset,
  showFolder = true,
}: {
  filter: LibraryFilter
  options: ReturnType<typeof deriveFilterOptions>
  folderOptions: FolderFilterOption[]
  activeCount: number
  onPatch: (patch: Partial<LibraryFilter>) => void
  onReset: () => void
  showFolder?: boolean
}) {
  return (
    <>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', fontWeight: 600 }}>
        <Icon name="Filter" size="xs" style={{ color: activeCount > 0 ? 'var(--accent)' : 'var(--text-muted)' }} />
        筛选
      </span>

      {/* 文件夹：只看某个音乐文件夹（含子目录）内的歌曲 */}
      {showFolder && folderOptions.length > 0 && (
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
    </>
  )
}
