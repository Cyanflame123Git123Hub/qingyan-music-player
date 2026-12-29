/**
 * HelpView - 独立帮助页（使用教程）
 *
 * 内容：核心操作、三态切换、快捷键、文件关联、自定义品牌
 */

import { Icon } from '@/components/Icon'
import { pageContainerStyle } from '@/components/layout/pageLayout'
import { useSettingsStore } from '@/stores/settingsStore'

const SECTIONS: ReadonlyArray<{
  title: string
  icon: Parameters<typeof Icon>[0]['name']
  items: ReadonlyArray<{ label: string; desc: string }>
}> = [
  {
    title: '快速开始',
    icon: 'Play',
    items: [
      { label: '播放歌曲', desc: '音乐库点击任意歌曲，底部播放器自动开始播放' },
      { label: '切歌', desc: '底部播放器「上一首 / 下一首」按钮，或在播放页「在播队列」点击歌曲' },
      { label: '搜索', desc: '音乐库 / 播放页「全库列表」顶部搜索框，输入歌名 / 艺术家 / 专辑名（Ctrl+K 快速聚焦）' },
      { label: '播放页标签', desc: '在播队列（默认）/ 播放历史 / 全库列表，底部播放栏队列按钮可直达' },
    ],
  },
  {
    title: '三态切换',
    icon: 'LayoutGrid',
    items: [
      { label: '完整版', desc: '侧边栏 + 主内容区 + 底部播放器，功能最全' },
      { label: '极简版', desc: '无侧边栏，顶部导航下拉，适合小屏' },
      { label: '迷你版', desc: '悬浮小窗，可拖拽，专注播放控制' },
      { label: '左键 / 右键', desc: '左键弹出三态菜单；右键循环切换' },
    ],
  },
  {
    title: '文件关联',
    icon: 'FileText',
    items: [
      { label: '设为默认', desc: '设置页 → 「设为默认音频播放器」→ 系统设置中选择 MusicPlayer（系统层标识，与可自定义的品牌名分离）' },
      { label: '双击播放', desc: 'mp3/flac/wav 等音频文件双击即唤起' },
      { label: '迷你模式', desc: '设置页「通用」勾选「文件关联时仅显示迷你播放器」后，双击音频文件直接唤起迷你播放器' },
    ],
  },
  {
    title: '自定义品牌',
    icon: 'Palette',
    items: [
      { label: '应用名', desc: '个性主题 → 自定义应用名称，仅影响窗口标题 / 托盘 / 快捷方式显示名，不改变系统层 MusicPlayer 标识与文件关联' },
      { label: '图标', desc: '个性主题 → 自定义图标文件，影响任务栏 / 快捷方式' },
      { label: '欢迎语', desc: '个人中心 → 自定义欢迎语，覆盖默认动态问候' },
    ],
  },
  {
    title: '快捷键',
    icon: 'Keyboard',
    items: [
      { label: '空格', desc: '播放 / 暂停（输入框聚焦时不响应）' },
      { label: '← / →', desc: '快退 / 快进 5 秒' },
      { label: 'M / R / F', desc: '静音切换 / 随机播放 / 全屏切换' },
      { label: 'Ctrl+K', desc: '聚焦当前页搜索框' },
      { label: 'Ctrl+1 ~ Ctrl+6', desc: '全局媒体控制：播放暂停 / 上一首 / 下一首 / 静音 / 音量+ / 音量-' },
      { label: 'Alt+0 ~ Alt+5', desc: '全局页面导航：日记 / 播放 / 歌单 / 音乐库 / 歌词 / 设置' },
      { label: 'Alt+M', desc: '全局唤起 / 隐藏迷你播放器' },
    ],
  },
]

export function HelpView() {
  const updateSetting = useSettingsStore((s) => s.updateSetting)

  const restoreUsageTips = () => {
    updateSetting('showUsageTips', true)
    window.dispatchEvent(new CustomEvent('qy:show-usage-tips'))
  }

  return (
    <div style={pageContainerStyle}>
      <h2 style={{ margin: '0 0 1.5rem', fontSize: 'var(--fs-xl)', color: 'var(--text-primary)' }}>
        使用教程
      </h2>
      <section
        style={{
          marginBottom: '2rem',
          padding: '1.25rem',
          background: 'var(--glass-base)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 12,
        }}
      >
        <h3 style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          margin: '0 0 0.5rem',
          fontSize: 'var(--fs-lg)',
          color: 'var(--text-primary)',
        }}>
          <Icon name="Info" size="sm" style={{ color: 'var(--accent)' }} />
          使用提示小窗
        </h3>
        <p style={{ margin: '0 0 1rem', color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', lineHeight: 1.6 }}>
          启动后独立展示的操作提示；若已勾选「关闭此提示不再显示此页」，可在下方重新开启并立即查看。
        </p>
        <button
          type="button"
          onClick={restoreUsageTips}
          style={{
            padding: '0.5rem 1.25rem',
            borderRadius: '50px',
            border: '1px solid var(--border-glass)',
            background: 'var(--glass-base)',
            color: 'var(--text-primary)',
            fontSize: 'var(--fs-sm)',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          重新显示使用提示
        </button>
      </section>
      {SECTIONS.map((section) => (
        <section
          key={section.title}
          style={{
            marginBottom: '2rem',
            padding: '1.25rem',
            background: 'var(--glass-base)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 12,
          }}
        >
          <h3
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              margin: '0 0 1rem',
              fontSize: 'var(--fs-lg)',
              color: 'var(--text-primary)',
            }}
          >
            <Icon name={section.icon} size="sm" style={{ color: 'var(--accent)' }} />
            {section.title}
          </h3>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {section.items.map((item, i) => (
              <li
                key={i}
                style={{
                  padding: '0.6rem 0',
                  borderBottom: i < section.items.length - 1 ? '1px solid var(--border-subtle)' : 'none',
                }}
              >
                <div style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: 'var(--fs-sm)' }}>
                  {item.label}
                </div>
                <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', marginTop: 2 }}>
                  {item.desc}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
