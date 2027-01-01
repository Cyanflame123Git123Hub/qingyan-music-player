/**
 * LyricCardModal - 歌词金句分享卡片（T25）
 *
 * 基于当前歌曲的歌词做金句分析（lyricQuoteAnalysis）挑句，渲染 1080×1080 PNG 卡片并支持保存。
 * 分析不出显著金句时随机抽样，不再固定取开头几行。
 * 每次成功生成都会写入一条记录（LyricCardService），供「歌词卡」记录页回看 / 重存。
 * 配色跟随 settingsStore（accent / 主题明暗），与 App 外观一致。
 *
 * 保存走主进程 card:save（保存对话框落盘）；预览直接 <img src=dataURL>。
 * 浏览器模式（无 Electron 桥）降级：只预览，保存按钮提示不可用。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { LyricCardRecord, Song } from '@/types'
import type { LyricLine } from '@/parsers/LyricParser'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'
import { useEscapeClose } from '@/hooks/useEscapeClose'
import {
  LYRIC_CARD_SIZE_IDS,
  LYRIC_CARD_SIZES,
  getLyricCardDimensions,
  lyricCardColors,
  renderLyricCard,
  renderLyricCardCanvas,
  type LyricCardSizeId,
} from '@/utils/lyricCard'
import { analyzeQuoteLines } from '@/utils/lyricQuoteAnalysis'
import { buildLyricCardGif } from '@/utils/lyricCardGif'
import {
  LIVE_PHOTO_DURATION_MS,
  QUOTE_VIDEO_DURATION_MS,
  buildLyricCardWebm,
  resolveQuoteStartSeconds,
} from '@/utils/lyricCardVideo'
import { resolveTheme } from '@/theme/themeInk'
import { loadCoverImage, resolveCoverUrl } from '@/utils/coverUrl'
import { getLyricCardService } from '@/services/LyricCardService'
import { err } from '@/utils/helpers'
import { FX_MODES, FX_LABELS, createFxState, type FxMode } from '@/components/views/visualizerFx'
import { Icon } from '@/components/Icon'

interface LyricCardModalProps {
  song: Song
  lines: LyricLine[]
  onClose: () => void
}


export function LyricCardModal({ song, lines, onClose }: LyricCardModalProps) {
  const accentColor = useSettingsStore((s) => s.accentColor)
  const theme = useSettingsStore((s) => s.theme)
  const spectrumMode = useUIStore((s) => s.spectrumMode)
  const [saving, setSaving] = useState(false)
  const [savedMsg, setSavedMsg] = useState<string | null>(null)
  /** T12：卡片背景是否用可视化效果渲染（默认跟随当前播放模式） */
  const [fxEnabled, setFxEnabled] = useState(true)
  const [fxMode, setFxMode] = useState<FxMode>(spectrumMode)
  /** 是否用歌曲封面作背景底图（与可视化效果可同时开启） */
  const [coverAsBg, setCoverAsBg] = useState(true)
  /** 可视化叠加在封面上的强度（0.15–1） */
  const [fxBlend, setFxBlend] = useState(0.5)
  /** 封面异步预加载：canvas 逐帧绘制同步调用，不能每帧 new Image；连同 URL 一起记，避免切歌串图 */
  const [coverState, setCoverState] = useState<{ url: string; img: HTMLImageElement } | null>(null)
  const coverUrl = resolveCoverUrl(song.cover)
  useEffect(() => {
    if (!coverUrl) {
      const id = setTimeout(() => setCoverState(null), 0)
      return () => clearTimeout(id)
    }
    return loadCoverImage(
      coverUrl,
      (img) => setCoverState({ url: coverUrl, img }),
      () => setCoverState(null),
    )
  }, [coverUrl])
  const coverImage = coverState?.url === coverUrl ? coverState.img : null
  /** 卡片比例（9:16 / 3:4 / 4:3 / 16:9 / 1:1） */
  const [size, setSize] = useState<LyricCardSizeId>('1:1')
  /**
   * 卡片类型：
   * - static：静态 PNG（全部比例，原行为不变）
   * - animated：动图 GIF（仅 1:1 大字卡；其他比例不提供）
   * - live：实况图（3 秒无声循环 WebM，支持全部常用比例）
   * - video：短视频（10 秒，带金句原始音频，需高精度歌词时间）
   */
  const [cardKindState, setCardKind] = useState<'static' | 'animated' | 'live' | 'video'>('static')
  /** 动图 / 视频编码进度（0-95，编码阶段完成后直接落盘） */
  const [encodeProgress, setEncodeProgress] = useState<number | null>(null)
  /** GIF 动图仅支持 1:1：其他比例直接按静态卡处理（派生而非 effect 回写，避免级联渲染） */
  const gifAllowed = size === '1:1'
  const cardKind = cardKindState === 'animated' && !gifAllowed ? 'static' : cardKindState

  // 金句分析：按情感浓度 / 意象打分挑句；分析不出任何句子时随机抽样（不固定开头几行）
  const analysis = useMemo(() => analyzeQuoteLines(lines, 4), [lines])
  const quoteLines = useMemo(
    () => analysis.indexes.map((i) => lines[i]?.text ?? '').filter((t) => t.trim() !== ''),
    [analysis, lines],
  )

  // 卡片绘制参数（歌词/歌曲信息/背景效果/尺寸变化时重算）
  const cardOpts = useMemo(() => {
    const c = lyricCardColors(theme)
    return {
      quoteLines,
      title: song.title,
      artist: song.artist,
      album: song.album,
      accent: accentColor,
      bgFrom: c.bgFrom,
      bgTo: c.bgTo,
      textPrimary: c.textPrimary,
      textSecondary: c.textSecondary,
      backgroundFx: fxEnabled ? fxMode : undefined,
      coverAsBg: coverAsBg && coverImage !== null,
      fxBlend,
      size,
    }
  }, [quoteLines, song.title, song.artist, song.album, accentColor, theme, fxEnabled, fxMode, coverAsBg, coverImage, fxBlend, size])

  // 静态 PNG 预览（动图卡预览改为 canvas 逐帧直绘，不再每帧生成 PNG dataURL）
  const dataUrl = useMemo(
    () => (quoteLines.length === 0 ? '' : renderLyricCard(cardOpts)),
    [cardOpts, quoteLines.length],
  )

  // 动图 / 实况图 / 短视频实时预览：canvas 直接绘制可视化帧，复用同一份 fxState 并单调推进时间，
  // 保证粒子/火焰/瀑布等有状态效果连贯运动（旧版每帧新建状态 + 每次生成完整 PNG，闪烁且卡顿）
  const animPreviewRef = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => {
    if (cardKind === 'static' || quoteLines.length === 0) return
    const canvas = animPreviewRef.current
    if (!canvas) return
    const dims = getLyricCardDimensions(size)
    const maxW = 440
    const scale = Math.min(1, maxW / dims.width)
    const cw = Math.max(1, Math.round(dims.width * scale))
    const ch = Math.max(1, Math.round(dims.height * scale))
    canvas.width = cw
    canvas.height = ch
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const fxState = createFxState()
    let now = 1000
    // 预览开场先预热少量帧，首屏就有完整画面
    for (let i = 0; i < 16; i++) {
      now += 50
      renderLyricCardCanvas(cardOpts, { fxState, maxWidth: maxW, animatedMs: now, coverImage })
    }
    const drawFrame = () => {
      now += 50
      const frame = renderLyricCardCanvas(cardOpts, { fxState, maxWidth: maxW, animatedMs: now, coverImage })
      if (!frame) return
      ctx.clearRect(0, 0, cw, ch)
      ctx.drawImage(frame, 0, 0, cw, ch)
    }
    drawFrame()
    const timer = window.setInterval(drawFrame, 60)
    return () => window.clearInterval(timer)
  }, [cardKind, quoteLines.length, cardOpts, size, coverImage])

  /** 本次打开对应的记录 id：StrictMode 双调用与切换尺寸/效果都复用同一条，避免记录堆积 */
  const recordIdRef = useRef<string | null>(null)

  // 生成即入库（「歌词卡」记录页的数据来源）：只存元数据，尺寸/效果变化覆盖同一条
  useEffect(() => {
    if (!dataUrl || quoteLines.length === 0) return
    const id = recordIdRef.current ?? ('lc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7))
    recordIdRef.current = id
    const record: LyricCardRecord = {
      id,
      songId: song.id,
      title: song.title,
      artist: song.artist,
      album: song.album,
      quoteLines,
      analysis: analysis.summary,
      random: analysis.random,
      fxMode: fxEnabled ? fxMode : undefined,
      cover: song.cover || undefined,
      coverAsBg: coverAsBg && coverImage !== null,
      fxBlend,
      size,
      animated: cardKind !== 'static',
      kind: cardKind,
      accent: accentColor,
      theme: resolveTheme(theme),
      createdAt: Date.now(),
    }
    void getLyricCardService().add(record).catch((e) => err('[LyricCard] record failed:', e))
  }, [dataUrl, quoteLines, analysis, song.id, song.title, song.artist, song.album, song.cover, fxEnabled, fxMode, coverAsBg, coverImage, fxBlend, size, cardKind, accentColor, theme])

  // 生成失败 / 空卡片 → 不渲染模态主体（让调用方隐藏按钮逻辑判断）
  const handleSave = useCallback(async () => {
    if (!dataUrl || saving) return
    setSaving(true)
    setSavedMsg(null)
    try {
      if (typeof window === 'undefined' || !window.electronAPI?.saveLyricCard) {
        setSavedMsg('保存不可用（非桌面环境）')
        return
      }
      // 与静态卡同口径：未勾选「用可视化效果做背景」时不叠加背景效果
      const fx = fxEnabled ? fxMode : undefined
      let url = dataUrl
      if (cardKind === 'animated') {
        setEncodeProgress(0)
        url = await buildLyricCardGif(
          (now, fxState) => renderLyricCardCanvas(
            { ...cardOpts, backgroundFx: fx },
            { fxState, maxWidth: 400, animatedMs: now, coverImage },
          ),
          {
            onProgress: (done, total) => setEncodeProgress(
              Math.min(95, Math.round((done / Math.max(1, total)) * 95)),
            ),
          },
        )
        if (!url) {
          setSavedMsg('动图卡生成失败')
          return
        }
      } else if (cardKind === 'live' || cardKind === 'video') {
        setEncodeProgress(0)
        const isVideo = cardKind === 'video'
        // 短视频需要原声：优先由主进程 mpv 只解码「金句起点起 10 秒」为 48k PCM WAV
        // （覆盖 WMA/APE/DSD 等 Chromium 解不了的格式，且不再整文件读入内存）；
        // mpv 通道不可用或失败时回退旧链路：读原始字节交给 decodeAudioData。
        let audio: { bytes: ArrayBuffer; startSec: number } | undefined
        if (isVideo) {
          const quoteStart = resolveQuoteStartSeconds(lines, analysis.indexes)
          const extract = window.electronAPI?.extractAudioTrack
          if (typeof extract === 'function') {
            const wav = await extract(song.path, quoteStart, QUOTE_VIDEO_DURATION_MS / 1000)
            if (wav) audio = { bytes: wav, startSec: 0 }
          }
          if (!audio) {
            const bytes = await window.electronAPI.readAudioFile?.(song.path)
            if (bytes) audio = { bytes, startSec: quoteStart }
          }
          if (!audio) {
            setSavedMsg('读取原始音频失败，无法生成带原声的短视频')
            return
          }
        }
        const frameDims = getLyricCardDimensions(size)
        const fxState = createFxState()
        const opts = { ...cardOpts, backgroundFx: fx }
        const generated = await buildLyricCardWebm({
          width: frameDims.width,
          height: frameDims.height,
          durationMs: isVideo ? QUOTE_VIDEO_DURATION_MS : LIVE_PHOTO_DURATION_MS,
          fps: 30,
          audio,
          draw: (ctx, elapsed) => {
            const frame = renderLyricCardCanvas(opts, {
              fxState,
              maxWidth: frameDims.width,
              animatedMs: 1000 + elapsed,
              coverImage,
            })
            if (frame) ctx.drawImage(frame, 0, 0, frameDims.width, frameDims.height)
          },
          onProgress: (ratio) => setEncodeProgress(Math.min(95, Math.round(ratio * 95))),
        })
        if (!generated) {
          setSavedMsg('视频导出不可用（当前环境不支持 MediaRecorder 编码）')
          return
        }
        url = generated
      }
      const path = await window.electronAPI.saveLyricCard(url, { label: size })
      setSavedMsg(path ? `已保存：${path}` : '已取消保存')
    } finally {
      setSaving(false)
      setEncodeProgress(null)
    }
  }, [dataUrl, saving, cardKind, cardOpts, fxEnabled, fxMode, size, song.path, lines, analysis.indexes, coverImage])

  // Escape 关闭（复用全局 useEscapeClose；onClose 经 ref 始终取最新，无需依赖数组）
  useEscapeClose(onClose)

  if (quoteLines.length === 0 || !dataUrl) {
    // 没有可用歌词时不显示卡片（调用方应据此隐藏入口）
    return null
  }

  const dims = getLyricCardDimensions(size)
  // 预览高度随视口收缩：主窗最小 900×600，竖图固定 330px 会挤掉底部保存按钮
  const previewStyle = {
    ...(dims.height >= dims.width
      ? { height: 'min(320px, 36vh)', width: 'auto' }
      : { width: '100%', maxWidth: 360, height: 'auto' }),
    maxWidth: '100%', objectFit: 'contain' as const, borderRadius: 10,
    border: '1px solid var(--border-subtle)',
    boxShadow: '0 8px 24px var(--shadow-deep)', display: 'block',
  }

  const closeBtn = {
    position: 'absolute', top: 12, right: 12,
    background: 'none', border: 'none', cursor: 'pointer',
    color: 'var(--text-muted)', display: 'flex', padding: 4, borderRadius: 6,
  } as const

  // 经 Portal 挂到 document.body：模态 position:fixed 若在 Shell 的 .view-enter
  //（will-change:transform）祖先内，该祖先会成为 fixed 定位基准，歌词页滚动后模态被推出视野。
  // 挂 body 后以视口为基准，任何滚动/视图切换下都可见。
  const modal = (
    <div
      role="dialog"
      aria-label="歌词金句分享卡片"
      style={{
        position: 'fixed', inset: 0, zIndex: 2000,
        background: 'var(--modal-scrim)',
        backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: 20,
      }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div
        style={{
          width: 'min(520px, 92vw)',
          maxHeight: 'calc(100vh - 40px)',
          background: 'var(--modal-surface)',
          border: '1px solid var(--border-glass)',
          borderRadius: 14,
          boxShadow: 'var(--shadow-glass-lg)',
          overflow: 'hidden',
          position: 'relative',
          display: 'flex', flexDirection: 'column',
        }}
      >
        {/* 头部 */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0,
          padding: '10px 16px', borderBottom: '1px solid var(--border)',
        }}>
          <Icon name="Share2" size="sm" style={{ color: 'var(--accent)' }} />
          <span style={{ flex: 1, fontSize: 'var(--fs-md)', fontWeight: 600 }}>生成歌词金句卡片</span>
          <button onClick={onClose} aria-label="关闭卡片预览" style={closeBtn}>
            <Icon name="X" size="sm" />
          </button>
        </div>

        {/* 中间区：矮窗下内部滚动，头部与底部保存按钮始终可见 */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>

        {/* 卡片预览（按所选比例等比缩放，竖图限高、横图限宽） */}
        <div style={{ padding: '10px 14px', display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
          {cardKind !== 'static' ? (
            <canvas
              ref={animPreviewRef}
              role="img"
              aria-label={`${song.title} 歌词卡片动效预览`}
              style={previewStyle}
            />
          ) : (
            <img
              src={dataUrl}
              alt={`${song.title} 歌词卡片`}
              style={previewStyle}
            />
          )}
        </div>

        {/* 常见分享比例切换 */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap',
          padding: '0 16px 8px',
        }}>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>尺寸</span>
          {LYRIC_CARD_SIZE_IDS.map((id) => (
            <button
              key={id}
              onClick={() => setSize(id)}
              aria-pressed={size === id}
              title={LYRIC_CARD_SIZES[id].label}
              style={{
                padding: '4px 9px', borderRadius: 6, cursor: 'pointer',
                fontSize: 'var(--fs-xs)',
                background: size === id ? 'var(--accent)' : 'var(--glass-subtle)',
                color: size === id ? 'var(--text-on-accent, #fff)' : 'var(--text-secondary)',
                border: `1px solid ${size === id ? 'var(--accent)' : 'var(--border-subtle)'}`,
                fontWeight: size === id ? 600 : 400,
              }}
            >{id}</button>
          ))}
          <span style={{ marginLeft: 'auto', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            {dims.width}×{dims.height}
          </span>
        </div>

        {/* 静态图片 / 动图卡 / 实况图 / 短视频切换：全部复用可视化效果逐帧渲染 */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap',
          padding: '0 16px 8px',
        }}>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>类型</span>
          {([
            { id: 'static', label: '静态卡片（PNG）' },
            { id: 'animated', label: '动图卡（GIF）· 仅 1:1' },
            { id: 'live', label: '实况图（3s 无声）' },
            { id: 'video', label: '短视频（10s 原声）' },
          ] as const).map((k) => {
            const disabled = k.id === 'animated' && !gifAllowed
            const on = cardKind === k.id
            return (
              <button
                key={k.id}
                onClick={() => { if (!disabled) setCardKind(k.id) }}
                aria-pressed={on}
                disabled={disabled}
                title={disabled ? '动图卡仅支持 1:1 大字卡片，其他比例请选静态卡 / 实况图 / 短视频' : undefined}
                style={{
                  padding: '4px 10px', borderRadius: 6,
                  cursor: disabled ? 'not-allowed' : 'pointer',
                  fontSize: 'var(--fs-xs)',
                  opacity: disabled ? 0.45 : 1,
                  background: on ? 'var(--accent)' : 'var(--glass-subtle)',
                  color: on ? 'var(--text-on-accent, #fff)' : 'var(--text-secondary)',
                  border: `1px solid ${on ? 'var(--accent)' : 'var(--border-subtle)'}`,
                  fontWeight: on ? 600 : 400,
                }}
              >{k.label}</button>
            )
          })}
          {cardKind === 'animated' && (
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
              复用可视化律动帧，导出 1.3 秒无缝循环 GIF
            </span>
          )}
          {cardKind === 'live' && (
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
              3 秒无声循环短片，支持全部常用比例，当作「会动的图片」
            </span>
          )}
          {cardKind === 'video' && (
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
              10 秒短片，音轨从金句时间点开始（需歌词带时间戳）
            </span>
          )}
        </div>

        {/* 金句分析结论：展示挑选依据（无分析结果时为随机兜底） */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 6,
          padding: '0 16px 8px', fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
        }}>
          <Icon name="Sparkles" size="xs" style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={analysis.summary}>
            {analysis.summary}
          </span>
          {analysis.random && (
            <span style={{
              flexShrink: 0, padding: '1px 6px', borderRadius: 4,
              fontSize: 'var(--fs-xs)', color: 'var(--accent)',
              background: 'var(--accent-light)', border: '1px solid var(--border-accent, var(--accent))',
            }}>随机</span>
          )}
        </div>

        {/* 卡片背景：「封面底图」与「可视化效果」可同时开启，叠加压暗蒙层保可读性 */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
          padding: '8px 16px', border: '1px solid var(--border-subtle)',
          borderTop: 'none',
        }}>
          <label style={{
            display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-xs)',
            color: coverUrl ? 'var(--text-secondary)' : 'var(--text-muted)',
            cursor: coverUrl ? 'pointer' : 'not-allowed',
          }} title={coverUrl ? undefined : '当前歌曲没有可用封面'}>
            <input
              type="checkbox"
              checked={coverAsBg && coverUrl !== null}
              disabled={!coverUrl}
              onChange={(e) => setCoverAsBg(e.target.checked)}
              style={{ width: 14, height: 14, accentColor: 'var(--accent)' }}
            />
            用封面做背景
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={fxEnabled}
              onChange={(e) => setFxEnabled(e.target.checked)}
              style={{ width: 14, height: 14, accentColor: 'var(--accent)' }}
            />
            用可视化效果做背景
          </label>
          <select
            value={fxMode}
            disabled={!fxEnabled}
            onChange={(e) => setFxMode(e.target.value as FxMode)}
            aria-label="背景可视化效果"
            style={{
              flex: 1, minWidth: 120, fontSize: 'var(--fs-xs)',
            }}
          >
            {FX_MODES.map((m) => (
              <option key={m} value={m}>{FX_LABELS[m].label}</option>
            ))}
          </select>
          {coverAsBg && coverUrl && fxEnabled && (
            <label style={{
              display: 'flex', alignItems: 'center', gap: 6, width: '100%',
              fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
            }}>
              可视化强度
              <input
                type="range"
                min={0.15}
                max={1}
                step={0.05}
                value={fxBlend}
                onChange={(e) => setFxBlend(Number(e.target.value))}
                aria-label="可视化叠加强度"
                style={{ flex: 1, accentColor: 'var(--accent)' }}
              />
              <span>{Math.round(fxBlend * 100)}%</span>
            </label>
          )}
        </div>

        </div>

        {/* 底部操作 */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0,
          padding: '10px 16px', borderTop: '1px solid var(--border)',
        }}>
          <span style={{ flex: 1, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            {savedMsg ?? `已挑选 ${quoteLines.length} 句金句`}
          </span>
          <button onClick={() => void handleSave()} disabled={saving} style={{
            display: 'flex', alignItems: 'center', gap: 6,
            padding: '8px 14px', borderRadius: 8,
            border: '1px solid var(--accent)',
            background: 'var(--accent)', color: 'var(--text-on-accent, #fff)',
            cursor: saving ? 'not-allowed' : 'pointer',
            opacity: saving ? 0.6 : 1, fontSize: 'var(--fs-sm)', fontWeight: 500,
          }}>
            <Icon name={saving ? 'Loader' : 'Download'} size="xs" style={saving ? { animation: 'spin 1s linear infinite' } : undefined} />
            {saving
              ? (encodeProgress !== null && encodeProgress < 95
                ? `生成中… ${encodeProgress}%`
                : '生成中…')
              : cardKind === 'animated'
                ? '保存为动图 GIF'
                : cardKind === 'live'
                  ? '保存为实况图'
                  : cardKind === 'video'
                    ? '保存为短视频（带原声）'
                    : '保存为图片'}
          </button>
        </div>
      </div>
      <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
    </div>
  )
  return createPortal(modal, document.body)
}

export default LyricCardModal
