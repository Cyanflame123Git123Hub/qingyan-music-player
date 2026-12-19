/**
 * themeImport - 主题导入数据净化（P1 修复：设置页审核）
 *
 * 导入的 JSON 是唯一绕过类型系统的入口（手改/旧版本/其他应用导出），
 * 未经校验直接写入会造成非法主题（data-theme 未知值）与极端动态背景参数
 * （如 blur=9999 的渲染/性能风险）。本模块把「字段级合法性 + 范围钳位」
 * 收敛为单一纯函数：合法字段进 patch，非法/越界项进入 skipped 提示列表。
 */

import type { AppSettings, DynBgEffect, ThemeMode } from '@/types'
import { THEME_PRESETS } from './presets'

const THEME_MODES: readonly ThemeMode[] = ['dark', 'light', 'system']
const DYN_BG_EFFECTS: readonly DynBgEffect[] = ['blur', 'clear', 'gradient']
const ACCENT_RE = /^#[0-9a-fA-F]{6}$/

function isThemeMode(v: unknown): v is ThemeMode {
  return typeof v === 'string' && (THEME_MODES as readonly string[]).includes(v)
}

function isDynBgEffect(v: unknown): v is DynBgEffect {
  return typeof v === 'string' && (DYN_BG_EFFECTS as readonly string[]).includes(v)
}

function isThemePreset(v: unknown): v is AppSettings['themePreset'] {
  return typeof v === 'string' && THEME_PRESETS.some((p) => p.id === v)
}

/** 数值钳位到 [min, max]（非法数值返回 null） */
function clampNum(v: unknown, min: number, max: number, round = false): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  const n = round ? Math.round(v) : v
  return Math.max(min, Math.min(max, n))
}

export interface ThemeImportResult {
  /** 可安全写入 store 的字段（仅含校验通过项） */
  patch: Partial<AppSettings>
  /** 被丢弃的非法字段名（供用户提示） */
  skipped: string[]
}

/** 校验并净化导入的主题数据：合法字段收集，非法/越界项跳过（越界数值钳位后保留） */
export function sanitizeImportedTheme(data: Record<string, unknown>): ThemeImportResult {
  const patch: Partial<AppSettings> = {}
  const skipped: string[] = []

  if (data.theme !== undefined) {
    if (isThemeMode(data.theme)) patch.theme = data.theme
    else skipped.push('theme')
  }

  if (data.themePreset !== undefined) {
    if (isThemePreset(data.themePreset)) patch.themePreset = data.themePreset
    else skipped.push('themePreset')
  }

  if (data.accentColor !== undefined) {
    if (typeof data.accentColor === 'string' && ACCENT_RE.test(data.accentColor)) patch.accentColor = data.accentColor
    else skipped.push('accentColor')
  }

  const blur = clampNum(data.dynBgBlur, 0, 60, true)
  if (data.dynBgBlur !== undefined) {
    if (blur !== null) patch.dynBgBlur = blur
    else skipped.push('dynBgBlur')
  }

  const brightness = clampNum(data.dynBgBrightness, 0.3, 1.2)
  if (data.dynBgBrightness !== undefined) {
    if (brightness !== null) patch.dynBgBrightness = brightness
    else skipped.push('dynBgBrightness')
  }

  const transitionMs = clampNum(data.dynBgTransitionMs, 400, 1500, true)
  if (data.dynBgTransitionMs !== undefined) {
    if (transitionMs !== null) patch.dynBgTransitionMs = transitionMs
    else skipped.push('dynBgTransitionMs')
  }

  if (data.dynBgEffect !== undefined) {
    if (isDynBgEffect(data.dynBgEffect)) patch.dynBgEffect = data.dynBgEffect
    else skipped.push('dynBgEffect')
  }

  if (data.dynBgPulse !== undefined) {
    if (typeof data.dynBgPulse === 'boolean') patch.dynBgPulse = data.dynBgPulse
    else skipped.push('dynBgPulse')
  }

  return { patch, skipped }
}
