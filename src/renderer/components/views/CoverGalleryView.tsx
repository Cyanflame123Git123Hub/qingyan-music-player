/**
 * CoverGalleryView - 封面图库（容器：管理模块 + 阅览模块的组合点）
 *
 * 架构拆分后的职责仅剩「装配」：
 * - ManageGalleryPanel（cover-gallery/ManageGalleryPanel.tsx）：全部管理能力
 *   （上传 / 改名 / 删除 / 批量操作 / 手动关联 / 排序 / 按歌曲筛选）
 * - CoverViewer（cover-gallery/CoverViewer.tsx）：独立图片阅览模块
 *   （放大阅览 / 幻灯片 / 时间轴），纯 props 驱动、零 IPC / store 依赖，
 *   可独立嵌入其他业务场景复用
 * - 两模块间唯一交互：onOpenViewer(纯数据图片列表, 初始索引) —— 无共享状态、
 *   无交叉 import，职责边界互不耦合
 *
 * 导出路径保持 '@/components/views/CoverGalleryView' 不变（App.tsx 无需改动），
 * 数据结构（electronAPI 封面系列接口、GalleryItem 派生）与拆分前完全一致。
 */

import { useState } from 'react'
import { useUIStore } from '@/stores/uiStore'
import { ManageGalleryPanel, type OpenCoverViewer } from '../cover-gallery/ManageGalleryPanel'
import { CoverViewer, type ViewerImage } from '../cover-gallery/CoverViewer'

export function CoverGalleryView({ onClose }: { onClose?: () => void }) {
  /** 阅览会话：纯数据图片列表 + 初始索引（null = 关闭，管理面板保持挂载不丢状态） */
  const [viewer, setViewer] = useState<{ images: ViewerImage[]; index: number } | null>(null)
  const setTab = useUIStore((s) => s.setTab)

  const openViewer: OpenCoverViewer = (images, index) => setViewer({ images, index })
  // 未传入 onClose 时（独立嵌入 / 单测）兜底回播放页
  const handleClose = onClose ?? (() => setTab('player'))

  return (
    <div style={{ position: 'relative', height: '100%' }}>
      <ManageGalleryPanel onOpenViewer={openViewer} onClose={handleClose} />
      {viewer && (
        <CoverViewer
          images={viewer.images}
          initialIndex={viewer.index}
          onClose={() => setViewer(null)}
          embedded
        />
      )}
    </div>
  )
}
