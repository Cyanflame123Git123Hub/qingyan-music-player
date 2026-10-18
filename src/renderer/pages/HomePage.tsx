/**
 * HomePage - 启动欢迎页
 * 统一使用 SVG 图标替代 Unicode emoji。
 */

import { Icon, type IconName } from '@/components/Icon'

interface HomePageProps {
  onStart?: () => void
}

export function HomePage({ onStart }: HomePageProps) {
  return (
    <div className="animate-fade-in" style={{
      minHeight: '100vh',
      background: 'linear-gradient(135deg, var(--bg-primary) 0%, var(--bg-tertiary) 50%, var(--bg-primary) 100%)',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '2rem',
    }}>
      {/* 标题区域 */}
      <div style={{ textAlign: 'center', marginBottom: '3rem' }}>
        <h1 style={{
          fontSize: 'var(--fs-4xl)',
          fontWeight: 800,
          background: 'var(--hero-gradient)',
          WebkitBackgroundClip: 'text',
          WebkitTextFillColor: 'transparent',
          marginBottom: '1rem',
          letterSpacing: '-0.02em',
        }}>
          青焰音乐日记
        </h1>
        <p style={{
          fontSize: 'var(--fs-xl)',
          color: 'var(--text-secondary)',
          fontWeight: 400,
          letterSpacing: '0.05em',
        }}>
          你的私人音乐空间
        </p>
      </div>

      {/* 特性卡片 */}
      <div style={{
        background: 'var(--glass-base)',
        border: '1px solid var(--border-subtle)',
        borderRadius: '16px',
        padding: '2.5rem',
        maxWidth: '480px',
        width: '100%',
        backdropFilter: 'blur(10px)',
        boxShadow: '0 8px 32px var(--scrim)',
      }}>
        <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {[
            { icon: 'Music', label: '本地音乐库管理' },
            { icon: 'Palette', label: '个性化主题切换' },
            { icon: 'FileText', label: '歌词实时显示' },
            { icon: 'Plug', label: '插件扩展系统' },
          ].map((item, index) => (
            <li key={index} style={{
              display: 'flex',
              alignItems: 'center',
              gap: '1rem',
              padding: '0.75rem 0',
              borderBottom: index < 3 ? '1px solid var(--border-subtle)' : 'none',
              color: 'var(--text-primary)',
              fontSize: 'var(--fs-lg)',
            }}>
              <Icon name={item.icon as IconName} size="lg" style={{ color: 'var(--accent-soft)', flexShrink: 0 }} />
              <span>{item.label}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* CTA 按钮 */}
      <button
        onClick={onStart}
        style={{
          marginTop: '2.5rem',
          padding: '1rem 3rem',
          fontSize: 'var(--fs-lg)',
          fontWeight: 600,
          color: 'var(--text-on-accent)',
          background: 'var(--hero-gradient)',
          border: 'none',
          borderRadius: '50px',
          cursor: 'pointer',
          boxShadow: '0 4px 20px var(--accent-glow)',
          transition: 'transform var(--transition-fast), box-shadow var(--transition-fast)',
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.transform = 'translateY(-2px)'
          e.currentTarget.style.boxShadow = '0 6px 24px var(--accent-glow)'
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.transform = 'translateY(0)'
          e.currentTarget.style.boxShadow = '0 4px 20px var(--accent-glow)'
        }}
      >
        <Icon name="Play" size="sm" />
        开始使用
      </button>
    </div>
  )
}
