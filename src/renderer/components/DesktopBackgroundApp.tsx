/**
 * DesktopBackgroundApp - 桌面背景窗口渲染入口
 *
 * 透明、无边框、非置顶的全屏窗口（主显示器工作区），铺满作为「壁纸层」：
 * - 频谱数据来自主进程 SpectrumBridge（mpv 编码模式 PCM → 128 频点）经 mpv:spectrum 广播，
 *   本窗口的 MpvAudioService 订阅后由 SpectrumVisualizer 消费真实频域帧（A2）；
 * - 监听 audio-state:update 广播（主窗口 → 主进程 → 全部窗口）显示当前曲目；
 * - 不拦截指针事件（pointer-events:none），桌面图标与下层常规窗口仍可交互；
 * - 无真实频谱帧 / 暂停时进入装饰态并明确标注「装饰模式」，避免假律动；
 * - 主题/强调色跟随 localStorage（与主窗口同源 session，刷新/重进自动还原）。
 *
 * 与 SpectrumImmersiveOverlay 的区别：
 * - 沉浸模式：主窗口内固定覆盖层，隐藏常规 UI；
 * - 桌面背景：独立透明窗口，作为系统级壁纸层渲染，不影响主窗口交互。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useUIStore, type SpectrumMode } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { SpectrumVisualizer } from '@/components/views/SpectrumVisualizer'
import { FX_LABELS } from '@/components/views/visualizerFx'
import { LyricParser, type LyricLine } from '@/parsers/LyricParser'
import { loadLyricText } from '@/services/LyricCache'
import { useMirrorStoreSync } from '@/utils/mirrorStoreSync'

export function DesktopBackgroundApp() {
  // 主窗口切换效果 / 强调色 / 频谱密度时实时同步到壁纸层（persist 不会跨窗自动水合）
  useMirrorStoreSync()
  const spectrumMode: SpectrumMode = useUIStore((s) => s.spectrumMode)
  const spectrumBarCount = useUIStore((s) => s.spectrumBarCount)
  const accentColor = useSettingsStore((s) => s.accentColor)
  const audioEngine = useSettingsStore((s) => s.audioEngine)
  const [currentTitle, setCurrentTitle] = useState<string | undefined>(undefined)
  const [spectrumActive, setSpectrumActive] = useState(false)
  const [spectrumEnabled, setSpectrumEnabled] = useState(true)
  // 歌词：当前行 + 下一行（桌面层只做弱展示，不做逐字/滚动高亮）
  const [lyricLines, setLyricLines] = useState<LyricLine[]>([])
  const [currentTime, setCurrentTime] = useState(0)
  const loadedLyricPathRef = useRef<string | null>(null)

  // 订阅主窗口广播的音频状态（经 main:broadcast 通道）
  useEffect(() => {
    const unsub = window.electronAPI?.onAudioStateUpdate?.((data) => {
      setCurrentTitle(data.song?.title || undefined)
      setCurrentTime(data.currentTime || 0)
      const lyricPath = data.song?.lyricPath ?? null
      if (lyricPath === loadedLyricPathRef.current) return
      loadedLyricPathRef.current = lyricPath
      if (!lyricPath) {
        setLyricLines([])
        return
      }
      // 桌面窗口与主窗口共享会话：歌词走同一份 LRU 缓存，切歌只多一次读盘
      void loadLyricText(lyricPath)
        .then((text) => {
          if (loadedLyricPathRef.current !== lyricPath) return
          setLyricLines(text ? LyricParser.parse(text).lines : [])
        })
        .catch(() => {
          if (loadedLyricPathRef.current === lyricPath) setLyricLines([])
        })
    })
    return () => { if (unsub) unsub() }
  }, [])

  // 当前歌词行索引：纯文本歌词（time 全 0）不参与同步，直接展示前两行
  const lyricIndex = useMemo(() => {
    for (let i = lyricLines.length - 1; i >= 0; i--) {
      if (lyricLines[i].time <= currentTime) return i
    }
    return -1
  }, [lyricLines, currentTime])
  const currentLyric = lyricIndex >= 0 ? lyricLines[lyricIndex]?.text : ''
  const nextLyric = lyricIndex >= 0 ? lyricLines[lyricIndex + 1]?.text : lyricLines[0]?.text

  // A2：仅在 active 布尔值变化时更新状态，不引入 30fps React 重渲染
  useEffect(() => {
    const unsub = window.electronAPI?.mpv?.onSpectrumFrame?.((frame) => {
      setSpectrumActive((prev) => (prev === frame.active ? prev : frame.active))
    })
    return () => { if (unsub) unsub() }
  }, [])

  // 主界面在前台时挂起壁纸层绘制（主进程按主窗口 focus/blur 广播）：
  // 两个窗口不同时抢 GPU 合成，修复「开启桌面背景后主界面卡顿/未响应」
  const [mainActive, setMainActive] = useState(false)
  useEffect(() => {
    const unsub = window.electronAPI?.onDesktopMainActive?.((active) => setMainActive(!!active))
    return () => { if (unsub) unsub() }
  }, [])

  // 频谱开关同步：关闭后主进程停止推帧，不能沿用最后一帧的 active=true 永远不标装饰模式
  useEffect(() => {
    const api = window.electronAPI?.mpv
    if (!api) return
    const apply = (state: { spectrumEnabled?: boolean } | null) => {
      if (!state) return
      const enabled = state.spectrumEnabled !== false
      setSpectrumEnabled(enabled)
      if (!enabled) setSpectrumActive(false)
    }
    void api.getState().then(apply).catch(() => { /* 主进程尚未就绪时忽略 */ })
    return api.onState(apply)
  }, [])

  // 主题同步：与 mini 窗口同口径（localStorage qingyan-settings）
  useEffect(() => {
    const applyThemeFromStorage = () => {
      try {
        const raw = localStorage.getItem('qingyan-settings')
        const s: Record<string, unknown> = raw ? (JSON.parse(raw).state ?? {}) : {}
        let t = (s.theme as string) ?? 'dark'
        if (t === 'system') t = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
        const d = document.documentElement
        d.setAttribute('data-theme', t)
        d.setAttribute('data-preset', (s.themePreset as string) ?? 'default')
        if (typeof s.accentColor === 'string') d.style.setProperty('--accent', s.accentColor)
      } catch { /* 损坏时保持默认 */ }
    }
    applyThemeFromStorage()
    const onStorage = (e: StorageEvent) => { if (e.key === 'qingyan-settings') applyThemeFromStorage() }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])
  return (
    <div
      aria-hidden
      style={{
        position: 'fixed',
        inset: 0,
        background: 'transparent',
        pointerEvents: 'none',
        userSelect: 'none',
      }}
    >
      <SpectrumVisualizer
        height="100%"
        barCount={spectrumBarCount}
        color={accentColor}
        chrome={false}
        pointerEvents="none"
        suspend={mainActive}
        ariaLabel="桌面背景频谱"
        style={{ height: '100%' }}
      />
      {/* 歌词层：当前行 + 下一行（桌面层弱展示，随主窗口广播的进度同步） */}
      {currentLyric && (
        <div
          aria-hidden
          style={{
            position: 'absolute',
            left: '50%',
            bottom: '14vh',
            transform: 'translateX(-50%)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 6,
            maxWidth: '72vw',
            pointerEvents: 'none',
            textAlign: 'center',
          }}
        >
          <span
            style={{
              fontSize: 'clamp(20px, 2.4vw, 40px)',
              fontWeight: 600,
              color: 'rgba(255,255,255,0.92)',
              textShadow: `0 2px 18px ${accentColor}66, 0 0 2px rgba(0,0,0,0.6)`,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              maxWidth: '72vw',
            }}
          >
            {currentLyric}
          </span>
          {nextLyric && (
            <span
              style={{
                fontSize: 'clamp(13px, 1.2vw, 20px)',
                color: 'rgba(255,255,255,0.45)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                maxWidth: '72vw',
              }}
            >
              {nextLyric}
            </span>
          )}
        </div>
      )}
      {/* 弱视觉标签：当前曲目 + 效果名；无真实频谱时标注装饰模式（桌面背景克制，不喧宾夺主） */}
      {(currentTitle || !spectrumActive) && (
        <div
          style={{
            position: 'absolute',
            bottom: 16,
            right: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            pointerEvents: 'none',
            maxWidth: '50vw',
          }}
        >
          <span
            style={{
              color: 'var(--text-muted, rgba(255,255,255,0.5))',
              fontSize: 'var(--fs-xs, 11px)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {currentTitle}
          </span>
          <span style={{ color: 'var(--text-muted, rgba(255,255,255,0.35))', fontSize: 'var(--fs-xs, 11px)' }}>
            {FX_LABELS[spectrumMode]?.label ?? spectrumMode}
            {audioEngine !== 'mpv'
              ? ' · 装饰模式（旧引擎不支持桌面频谱）'
              : !spectrumEnabled
                ? ' · 装饰模式（实时频谱分析已关闭）'
                : !spectrumActive
                  ? ' · 装饰模式（暂无真实频谱）'
                  : ''}
          </span>
        </div>
      )}
    </div>
  )
}

export default DesktopBackgroundApp
