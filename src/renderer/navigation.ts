/**
 * 主导航唯一数据源：侧栏（Sidebar）与极简模式顶部「导航」下拉（Titlebar）共用。
 *
 * 两项用途：
 * - 保证两处入口的视图集合、顺序、标签与图标完全一致，避免新增页面后极简模式漏入口
 * - 极简模式白名单（App.tsx SIMPLE_MODE_VIEWS）与本文件的全部 key 对齐
 */

import type { ViewKey } from '@/stores/uiStore'
import type { IconName } from '@/components/Icon'

export interface NavigationItem {
  key: ViewKey
  label: string
  icon: IconName
}

/** 9 个主导航项（与侧栏顺序一致） */
export const NAV_ITEMS: readonly NavigationItem[] = [
  { key: 'diary', label: '日记', icon: 'NotebookPen' },
  { key: 'player', label: '播放', icon: 'Music' },
  { key: 'lyrics', label: '歌词', icon: 'FileText' },
  { key: 'playlist', label: '歌单', icon: 'List' },
  { key: 'album', label: '专辑', icon: 'Disc3' },
  { key: 'library', label: '音乐库', icon: 'Library' },
  { key: 'artist', label: '艺术家', icon: 'UserRound' },
  { key: 'visualizer', label: '可视化', icon: 'Activity' },
  { key: 'covers', label: '封面图库', icon: 'Images' },
]

/** 5 个工具项（与侧栏分隔线下方顺序一致） */
export const TOOL_ITEMS: readonly NavigationItem[] = [
  { key: 'profile', label: '个人中心', icon: 'Contact' },
  { key: 'theme', label: '个性主题', icon: 'Palette' },
  { key: 'settings', label: '设置', icon: 'Settings' },
  { key: 'help', label: '帮助', icon: 'HelpCircle' },
  { key: 'about', label: '关于', icon: 'Info' },
]

/** 全部导航项（主导航 + 工具） */
export const ALL_NAV_ITEMS: readonly NavigationItem[] = [...NAV_ITEMS, ...TOOL_ITEMS]
