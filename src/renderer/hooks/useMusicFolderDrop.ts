import { useCallback, useRef, useState } from 'react'
import { AUDIO_EXTS } from '../../shared/audio-formats'

/** 音乐文件夹区「拖曳添加」的对外形态（设置页 / 音乐库面板两处入口共用） */
export interface MusicFolderDropResult {
  /** 正在拖悬（供容器高亮虚线框） */
  isDragOver: boolean
  /** 拖入相关的就地提示（重复添加 / 预检失败原因 / 音频文件导入结果） */
  dropMsg: string | null
  /** 清空提示（宿主切换状态时调用，如确认授权完成） */
  clearMsg: () => void
  onDragOver: (e: React.DragEvent) => void
  onDragLeave: (e: React.DragEvent) => void
  onDrop: (e: React.DragEvent) => void
}

/** 判断路径是否为支持播放的音频文件（与 AUDIO_EXTS 同一口径；兼容 Windows 反斜杠分隔符） */
function isAudioPath(p: string): boolean {
  const seg = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  const dot = p.lastIndexOf('.')
  if (dot <= seg) return false // 无扩展名（目录名里的点不算）
  return AUDIO_EXTS.includes(p.slice(dot).toLowerCase())
}

/**
 * 音乐文件夹区「拖曳添加」通用逻辑。
 *
 * 路径提取链路：drop 的 File 对象 → preload webUtils.getPathForFile → 磁盘绝对路径
 * （Electron ≥32 已移除 File.path，渲染层无法绕过 preload 拿到真实路径）。
 *
 * 安全模型与系统对话框完全同权：
 * 1. 拖入路径按不可信输入送主进程 `fs:prepare-dropped-directory` 预检（checkDirScannable）；
 * 2. 通过后主进程签发一次性授权令牌，渲染层把目录放进 pendingDir 确认条；
 * 3. 用户点击「确认授权」才消费令牌持久化授权（fs:authorize-directory）——拖入本身不授权。
 *
 * 拖入音频文件（非文件夹）：先送主进程 `fs:prepare-dropped-audio-files` 逐项校验
 * （绝对路径 + 音频扩展名 + 真实文件）并对所在目录做**会话级**授权（不写持久白名单，
 * 与系统「打开文件」对话框同权），通过的文件再回调 onAudioFiles 由宿主导入曲库。
 *
 * 应用内拖拽（行排序、歌词卡片等）通过 dataTransfer.types 判定自动忽略。
 */
export function useMusicFolderDrop(opts: {
  /** 目录预检通过后回调：宿主把目录放进待授权确认条（pendingDir） */
  onDirectoryPending: (dir: string) => void
  /** 拖入音频文件（非文件夹）时回调：宿主自行导入或提示 */
  onAudioFiles?: (paths: string[]) => void
  /** 目录是否已在音乐文件夹列表中（去重提示用） */
  isExistingFolder?: (dir: string) => boolean
}): MusicFolderDropResult {
  const [isDragOver, setDragOver] = useState(false)
  const [dropMsg, setDropMsg] = useState<string | null>(null)
  // 防抖：drop 处理期间重复 drop 直接忽略（拖多个文件夹时手抖双投）
  const handlingRef = useRef(false)

  const onDragOver = useCallback((e: React.DragEvent) => {
    // 应用内拖拽（行排序 / 歌词卡片）：dataTransfer 不含 Files，不接管也不高亮
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    setDragOver(true)
  }, [])

  const onDragLeave = useCallback((e: React.DragEvent) => {
    // 在子元素间移动时 relatedTarget 仍在本容器内，不闪灭高亮
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDragOver(false)
  }, [])

  const onDrop = useCallback((e: React.DragEvent) => {
    setDragOver(false)
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    const api = window.electronAPI
    if (!api?.getPathForFile || !api?.prepareDroppedDirectory) {
      setDropMsg('该功能仅在桌面应用中可用')
      return
    }
    if (handlingRef.current) return
    const files = Array.from(e.dataTransfer.files)
    if (files.length === 0) return
    handlingRef.current = true

    void (async () => {
      try {
        // 先本地分流：音频文件不占用文件夹令牌；其余逐个向主进程预检
        const audio: string[] = []
        const dirs: string[] = []
        for (const f of files) {
          const p = api.getPathForFile(f)
          if (!p) continue // 渲染层自造的 File / 非磁盘项
          if (isAudioPath(p)) audio.push(p)
          else dirs.push(p)
        }

        let prepared: string | null = null
        let firstError: string | null = null
        let dupHint = false
        for (const p of dirs) {
          // 去重判断前置：已在列表中的目录不预检、不签令牌
          if (opts.isExistingFolder?.(p)) {
            dupHint = true
            continue
          }
          // 主进程令牌按 sender 单槽：只给「将要进入确认条的第 1 个」目录签令牌。
          // 若对后续目录也调用预检，令牌会被最后一个覆盖，确认第 1 个时必然错配失败。
          if (prepared) continue
          const res = await api.prepareDroppedDirectory(p)
          if (!res.ok) {
            firstError ??= res.reason ?? '该文件夹不能添加为音乐库'
            continue
          }
          prepared = p
        }

        // 先对音频文件做校验 + 会话级授权（不触碰文件夹令牌），再交给宿主导入
        let allowedAudio = audio
        if (audio.length > 0) {
          if (typeof api.prepareDroppedAudioFiles === 'function') {
            const preparedAudio = await api.prepareDroppedAudioFiles(audio)
            allowedAudio = preparedAudio.ok
            if (preparedAudio.rejected.length > 0 && firstError === null) {
              firstError =
                preparedAudio.rejected.length === 1
                  ? `${preparedAudio.rejected[0].reason}：${preparedAudio.rejected[0].path}`
                  : `${preparedAudio.rejected.length} 个拖入文件不可用（${preparedAudio.rejected[0].reason}）`
            }
          }
          if (allowedAudio.length > 0) opts.onAudioFiles?.(allowedAudio)
        }

        const hints: string[] = []
        if (prepared) opts.onDirectoryPending(prepared)
        if (dirs.length > 1 && prepared) hints.push(`一次确认一个文件夹，已取第 1 个可添加的（共 ${dirs.length} 个）`)
        if (dupHint) hints.push('拖入的文件夹已在列表中')
        if (firstError) hints.push(firstError)
        if (!prepared && dirs.length > 0 && hints.length === 0) hints.push('未能识别可添加的文件夹')
        setDropMsg(hints.length > 0 ? hints.join('；') : null)
      } finally {
        handlingRef.current = false
      }
    })()
  }, [opts])

  const clearMsg = useCallback(() => setDropMsg(null), [])

  return { isDragOver, dropMsg, clearMsg, onDragOver, onDragLeave, onDrop }
}
