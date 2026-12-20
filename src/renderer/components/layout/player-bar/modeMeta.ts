/**
 * 播放模式元信息（图标 + 中文名）单一真源
 *
 * 展开态 / 折叠态播放栏此前各自维护一份 map，导致 tooltip 文案漂移为
 * 「顺序 / 随机」与「顺序播放 / 随机播放」（播放模式审核 P5）。
 */

import type { IconName } from '@/components/Icon'
import type { PlayMode } from '@/types'

export const PLAY_MODE_META: Record<PlayMode, { icon: IconName; label: string }> = {
  sequential: { icon: 'List', label: '顺序播放' },
  single: { icon: 'Repeat1', label: '单曲循环' },
  loop: { icon: 'Repeat', label: '列表循环' },
  shuffle: { icon: 'Shuffle', label: '随机播放' },
}
