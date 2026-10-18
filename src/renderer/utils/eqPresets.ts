/**
 * EQ 预设定义 - 共享常量
 *
 * 10 段参数均衡器频率点及预设增益值。
 * 供 AudioService（音频处理）和 SettingsView（UI 显示）统一引用，
 * 避免维护两处数据导致的不一致。
 */

/** 10 段 EQ 频率（Hz） */
export const EQ_FREQUENCIES = [
  32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000,
] as const

/** EQ 预设增益值（单位 dB，范围 -12 ~ +12） */
export const EQ_PRESETS: Record<string, number[]> = {
  default: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  bass: [6, 5, 3, 1, 0, 0, 0, 0, 0, 0],
  treble: [0, 0, 0, 0, 0, 0, 1, 3, 5, 6],
  rock: [5, 3, 0, -1, 0, 2, 4, 5, 5, 4],
  pop: [-1, 2, 5, 5, 3, 0, -1, -1, 0, 0],
  classical: [3, 2, 0, 0, 0, 0, 2, 3, 4, 5],
  jazz: [2, 3, 2, -1, 0, 1, 3, 4, 4, 3],
  vocal: [-2, -1, 3, 5, 5, 3, 0, -1, -2, -2],
}

/** 预设名称映射（中文） */
export const EQ_PRESET_NAMES: Record<string, string> = {
  default: '默认',
  bass: '重低音',
  treble: '高音增强',
  rock: '摇滚',
  pop: '流行',
  classical: '古典',
  jazz: '爵士',
  vocal: '人声',
}
