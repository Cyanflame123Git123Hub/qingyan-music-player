/**
 * DynamicBackground - 歌曲封面驱动的应用动态背景
 *
 * 机制：
 * - 订阅 audioStore.currentSong（换歌钩子）：封面 URL 变化时，新图层以
 *   CSS keyframes 淡入（.dyn-bg-layer-enter），旧图层垫在下方形成交叉淡入淡出；
 * - 渲染：background-size: cover + center（任意分辨率自适应）+ scale 抵消模糊
 *   边缘透明 + 主题渐变叠加融合；滤镜由 --dyn-bg-filter 令牌提供（主题感知），
 *   效果模式为 clear/gradient 时按设置内联合成；
 * - 效果模式（dynBgEffect）：blur 模糊 / clear 清晰压暗 / gradient 模糊+径向渐变；
 * - 律动（dynBgPulse）：useAudioPulse 写 --pulse 驱动呼吸缩放，仅 transform 合成层；
 * - 预加载：当前曲变化时预载队列下一首封面（peekNext），消除切歌首帧延迟；
 * - 降级：无封面或设置关闭时不渲染图层，应用回落为主题默认背景；
 * - 可访问性：prefers-reduced-motion 时禁用淡入动画与律动（见 index.css 与 hook）。
 */

import { useEffect, useRef, useState } from 'react'
import { useAudioStore } from '@/stores/audioStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useQueueStore } from '@/stores/queueStore'
import { resolveCoverUrl, preloadCover } from '@/utils/coverUrl'
import { useAudioPulse } from '@/hooks/useAudioPulse'

/** 淡入动画时长，需与 index.css 的 .dyn-bg-layer-enter（--dyn-bg-duration）一致 */
const TRANSITION_MS = 800
/** 多封面轮播间隔：单曲关联多张封面时，背景按展示顺序交叉淡入切换（仅播放中 + 未 reduced-motion） */
const MULTI_COVER_ROTATE_MS = 6000

interface CoverLayerProps {
  url: string
  fadeIn: boolean
  /** 效果模式合成的滤镜；undefined 时回落 var(--dyn-bg-filter) 主题令牌 */
  filter?: string
}

/** 单层封面背景：滤镜 + 放大防边缘透明 + 可选律动呼吸缩放 */
function CoverLayer({ url, fadeIn, filter }: CoverLayerProps) {
  return (
    <div
      className={fadeIn ? 'dyn-bg-layer-enter' : undefined}
      style={{
        position: 'absolute',
        inset: 0,
        backgroundImage: `url("${url}")`,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        filter: filter ?? 'var(--dyn-bg-filter)',
        transform: 'scale(calc(1.15 + var(--pulse, 0) * 0.05))',
      }}
    />
  )
}

export function DynamicBackground() {
  const currentSong = useAudioStore((s) => s.currentSong)
  const isPlaying = useAudioStore((s) => s.isPlaying)
  const enabled = useSettingsStore((s) => s.dynamicBackgroundEnabled)
  const effect = useSettingsStore((s) => s.dynBgEffect)
  const blur = useSettingsStore((s) => s.dynBgBlur)
  const brightness = useSettingsStore((s) => s.dynBgBrightness)
  const pulseEnabled = useSettingsStore((s) => s.dynBgPulse)

  // 当前歌曲的全部关联封面（按主进程展示顺序，剔除磁盘缺失项）；单封面 / 无关联时列表长度为 0/1，
  // 回落 song.cover 单图行为（轮播仅在 ≥2 张时激活）
  const [coverList, setCoverList] = useState<string[]>([])
  const songId = currentSong?.id ?? ''
  useEffect(() => {
    // setTimeout 宏任务延迟：避免在 effect 体内同步 setState（react-hooks/set-state-in-effect）；
    // 读 songId 稳定基本量（对象引用 currentSong 变化不重跑，依赖收敛到 [songId, enabled]）
    let alive = true
    const id = setTimeout(() => {
      if (!alive) return
      if (!enabled || !songId) {
        setCoverList([])
        return
      }
      void window.electronAPI.listCoversBySong(songId)
        .then((covers) => {
          if (!alive) return
          setCoverList(covers.map((c) => c.path).filter((p) => resolveCoverUrl(p) !== null))
        })
        .catch(() => { /* 拉取失败保持空列表，回落 song.cover 单图 */ })
    }, 0)
    return () => { alive = false; clearTimeout(id) }
  }, [songId, enabled])

  // 背景图源：多封面轮播时按 interval 推进索引（交叉淡入由 CoverLayer 双层机制承担），
  // 单封面 / 无封面时取 song.cover 保持原行为
  const [rotateIdx, setRotateIdx] = useState(0)
  const multi = enabled && coverList.length > 1
  const url = multi
    ? resolveCoverUrl(coverList[rotateIdx % coverList.length])
    : (enabled ? resolveCoverUrl(currentSong?.cover) : null)

  // 多封面轮播：仅播放中 + 多封面时推进；切歌 / 暂停 / 关闭时复位索引避免跳帧
  useEffect(() => {
    if (!multi || !isPlaying) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduced) return // 无障碍：reduced-motion 下不轮播，固定首图
    const id = setInterval(() => {
      setRotateIdx((i) => (i + 1) % Math.max(1, coverList.length))
    }, MULTI_COVER_ROTATE_MS)
    return () => clearInterval(id)
  }, [multi, isPlaying, coverList.length])
  useEffect(() => {
    // 切歌时复位轮播索引：setTimeout 宏任务延迟避免同步 setState（react-hooks/set-state-in-effect）
    const id = setTimeout(() => setRotateIdx(0), 0)
    return () => clearTimeout(id)
  }, [currentSong?.id])

  // 双层交叉淡入：current 淡入覆盖，previous 垫底下层，动画结束后移除
  const [current, setCurrent] = useState<string | null>(url)
  const [previous, setPrevious] = useState<string | null>(null)
  // P2-13 修复：ref 在 effect 内读写（规则允许），渲染期不访问 ref。
  // url 变化时 effect 把旧 current 记为 previous，TRANSITION_MS 后清除旧层。
  const prevUrlRef = useRef(url)
  useEffect(() => {
    setPrevious(prevUrlRef.current)
    prevUrlRef.current = url
    setCurrent(url)
    // 动画结束后清掉旧层；url 快速连变时旧定时器由 cleanup 取消
    const timer = setTimeout(() => setPrevious(null), TRANSITION_MS)
    return () => clearTimeout(timer)
  }, [url])

  // 预加载队列下一首封面，切歌时背景即时可用
  useEffect(() => {
    const next = useQueueStore.getState().peekNext()
    if (next?.song) preloadCover(next.song.cover)
  }, [currentSong?.id])

  // 音频律动：仅播放中且用户开启时驱动 --pulse（容器上消费）
  const containerRef = useRef<HTMLDivElement>(null)
  useAudioPulse(pulseEnabled && isPlaying && !!current, containerRef)

  // 效果模式滤镜合成；blur 模式回落主题感知令牌（含 App.tsx 的用户参数覆写）
  let filter: string | undefined
  if (effect === 'clear') {
    filter = `brightness(${brightness}) saturate(1.05)`
  } else if (effect === 'gradient') {
    filter = `blur(${blur}px) brightness(${brightness}) saturate(1.4)`
  }

  // 无封面 / 设置关闭：不渲染任何图层，保持主题默认背景
  if (!current) return null

  return (
    <div
      ref={containerRef}
      aria-hidden
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 0,
        overflow: 'hidden',
        pointerEvents: 'none',
        contain: 'strict',
      }}
    >
      {previous && <CoverLayer url={previous} fadeIn={false} filter={filter} />}
      <CoverLayer key={current} url={current} fadeIn filter={filter} />
      {/* gradient 模式：accent 径向渐变与封面混合 */}
      {effect === 'gradient' && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background:
              'radial-gradient(ellipse 70% 55% at 50% 30%, color-mix(in srgb, var(--accent) 18%, transparent) 0%, transparent 70%)',
          }}
        />
      )}
      {/* 主题渐变叠加：顶部薄纱（--dyn-bg-veil，主题感知），底部融入 --bg-primary */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background:
            'linear-gradient(180deg, var(--dyn-bg-veil) 0%, transparent 30%, var(--bg-primary) 96%)',
        }}
      />
    </div>
  )
}

export default DynamicBackground
