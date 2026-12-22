/**
 * useAudioPulse - 音频律动脉冲
 *
 * 复用 IAudioService 的统一频谱数据（与 SpectrumVisualizer 同源：
 * mpv 引擎为主进程 PCM 分析支路 128 频点，旧引擎为 AnalyserNode），
 * 取低频段（前 1/8 频率 bin，约底鼓/贝斯区）平均能量，经「快升慢降」平滑后
 * 以 CSS 变量 --pulse（0~1）写到目标元素，驱动 transform/opacity 呼吸效果。
 *
 * 性能预算：
 * - rAF + ~30fps 节流（对齐 SpectrumVisualizer）；
 * - 仅写 CSS 变量，不触发 React 重渲染；消费方只用 transform/opacity（合成层）；
 * - 暂停/无数据时能量自然衰减回 0；应用内「减少动态效果」开启时完全不启动。
 */

import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { getAudioService } from '@/stores/audioStore'
import { useSettingsStore } from '@/stores/settingsStore'

/** 帧间隔 ms（~30fps） */
const FRAME_MS = 33

export function useAudioPulse(enabled: boolean, target: RefObject<HTMLElement | null>): void {
  const rafRef = useRef(0)
  const lastFrameRef = useRef(0)
  const smoothRef = useRef(0)
  // 应用内「减少动态效果」开关（默认跟随系统，可在设置中覆盖）
  const reduceMotion = useSettingsStore((s) => s.reduceMotion)

  useEffect(() => {
    if (!enabled) return
    if (reduceMotion) return

    // 在 effect 内固定目标节点：cleanup 时不再读取可能已变化的 ref.current
    const el = target.current

    const tick = (now: number) => {
      rafRef.current = requestAnimationFrame(tick)
      if (now - lastFrameRef.current < FRAME_MS) return
      lastFrameRef.current = now

      const svc = getAudioService()
      const data = svc?.getAnalyserData()
      let energy = 0
      if (data && data.length > 0) {
        const n = Math.max(1, Math.floor(data.length / 8))
        let sum = 0
        for (let i = 0; i < n; i++) sum += data[i]
        energy = sum / n / 255
      }

      // 快升慢降：击鼓感跟手、余韵自然回落
      smoothRef.current =
        energy > smoothRef.current
          ? smoothRef.current * 0.6 + energy * 0.4
          : smoothRef.current * 0.92 + energy * 0.08

      el?.style.setProperty('--pulse', smoothRef.current.toFixed(3))
    }

    rafRef.current = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(rafRef.current)
      smoothRef.current = 0
      el?.style.setProperty('--pulse', '0')
    }
  }, [enabled, target, reduceMotion])
}
