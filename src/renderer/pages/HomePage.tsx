/**
 * HomePage - 启动问候页（欢迎页）
 *
 * 本页仅负责问候语与首次引导，不再显示开关（showWelcome 由「个人中心」统一管理；
 * 关闭后启动直接进入应用）。3 条使用帮助提示已独立为 UsageTipsDialog 首层小窗，
 * 进入应用后展示，与本页分离。统一使用 SVG 图标替代 Unicode emoji。
 */

import { useState } from 'react'
import { Icon } from '@/components/Icon'
import { useSettingsStore } from '@/stores/settingsStore'
import { useLibraryStore } from '@/stores/libraryStore'
import { useAudioStore } from '@/stores/audioStore'
import { generateGreeting } from '@/utils/greeting'

interface HomePageProps {
  onStart?: () => void
  /** 加载中模式：App 后台初始化未完成时显示进度提示，无按钮自动切换 */
  loading?: boolean
  /** 启动超时兜底：App 5s 未就绪时置 true，显示错误提示而非转圈 */
  bootTimedOut?: boolean
}

export function HomePage({ onStart, loading = false, bootTimedOut = false }: HomePageProps) {
  const userProfile = useSettingsStore((s) => s.userProfile)
  const customGreeting = useSettingsStore((s) => s.customGreeting)
  const songCount = useLibraryStore((s) => s.songs.size)
  const lastSongTitle = useAudioStore((s) => s.currentSong?.title)

  const [step, setStep] = useState(userProfile ? 'done' : 'guide') // 'guide' | 'done'
  const [guideNickname, setGuideNickname] = useState('')
  const [guideBirthday, setGuideBirthday] = useState('')

  // 动态问候语（日常模式显示）
  const greeting = generateGreeting({
    now: new Date(),
    nickname: userProfile?.nickname,
    birthday: userProfile?.birthday,
    customGreeting,
    songCount,
    lastSongTitle,
  })

  const handleStart = () => onStart?.()

  const handleGuideSave = () => {
    useSettingsStore.getState().updateSetting('userProfile', {
      nickname: guideNickname.trim() || undefined,
      birthday: guideBirthday || undefined,
    })
    setStep('done')
    // 首次引导保存即进入应用（与「开始使用」CTA 同义，避免保存后还要再点一次）
    onStart?.()
  }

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
        {/* 动态问候语（首次引导时不显示） */}
        {step === 'done' && (
          <p style={{
            fontSize: 'var(--fs-xl)',
            color: 'var(--text-secondary)',
            fontWeight: 400,
            letterSpacing: '0.05em',
          }}>
            {greeting}
          </p>
        )}
      </div>

      {/* 首次引导表单 */}
      {step === 'guide' && (
        <div style={{
          background: 'var(--glass-base)',
          border: '1px solid var(--border-subtle)',
          borderRadius: '16px',
          padding: '2rem',
          maxWidth: '420px',
          width: '100%',
          backdropFilter: 'blur(10px)',
        }}>
          <h3 style={{ marginBottom: '1.5rem', fontSize: 'var(--fs-lg)', fontWeight: 600 }}>
            欢迎使用，先简单认识一下
          </h3>
          <div style={{ marginBottom: '1rem' }}>
            <label style={{ display: 'block', fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', marginBottom: '0.5rem' }}>
              你的昵称（可空）
            </label>
            <input
              style={{ width: '100%', padding: '0.625rem', borderRadius: '8px', border: '1px solid var(--border-subtle)', background: 'var(--bg-secondary)', color: 'var(--text-primary)' }}
              value={guideNickname}
              onChange={(e) => setGuideNickname(e.target.value)}
              placeholder="留空则不称呼"
              maxLength={20}
            />
          </div>
          <div style={{ marginBottom: '1.5rem' }}>
            <label style={{ display: 'block', fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', marginBottom: '0.5rem' }}>
              你的生日（可空）
            </label>
            <input
              type="date"
              style={{ width: '100%', padding: '0.625rem', borderRadius: '8px', border: '1px solid var(--border-subtle)', background: 'var(--bg-secondary)', color: 'var(--text-primary)' }}
              value={guideBirthday}
              onChange={(e) => setGuideBirthday(e.target.value)}
            />
          </div>
          <button
            onClick={handleGuideSave}
            style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', border: 'none', background: 'var(--hero-gradient)', color: 'var(--text-on-accent)', fontWeight: 600, cursor: 'pointer' }}
          >
            开始使用
          </button>
        </div>
      )}

      {/* 日常模式：CTA 按钮 / 加载进度 / 启动超时兜底 */}
      {step === 'done' && loading && !bootTimedOut && (
        /* 加载中模式：App 后台初始化，显示进度提示，无按钮自动切换 */
        <div style={{
          marginTop: '2.5rem',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '0.75rem',
        }}>
          <div style={{
            width: 32,
            height: 32,
            border: '3px solid var(--border-subtle)',
            borderTopColor: 'var(--accent)',
            borderRadius: '50%',
            // 内联 keyframes 兜底（项目无全局 spin 动画）
            animation: 'homepage-spin 0.8s linear infinite',
          }} />
          <style>{`@keyframes homepage-spin { to { transform: rotate(360deg); } }`}</style>
          <span style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-sm)' }}>
            正在为你准备音乐空间…
          </span>
        </div>
      )}

      {/* 启动超时兜底：App 5s 未就绪，显示错误提示 + 进入按钮，避免被永久挡在欢迎页 */}
      {step === 'done' && loading && bootTimedOut && (
        <div style={{
          marginTop: '2.5rem',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '1rem',
          maxWidth: '420px',
          width: '100%',
          padding: '1.25rem',
          background: 'var(--glass-base)',
          border: '1px solid var(--border-subtle)',
          borderRadius: '12px',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--accent)', fontSize: 'var(--fs-md)', fontWeight: 600 }}>
            <Icon name="AlertTriangle" size="sm" />
            启动加载超时
          </div>
          <p style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', textAlign: 'center', lineHeight: 1.6 }}>
            应用初始化耗时超过预期，部分功能可能未完全加载。<br />
            你可以直接进入应用，部分功能将在初始化完成后自动就绪。
          </p>
          <button
            onClick={handleStart}
            style={{
              padding: '0.625rem 2rem',
              fontSize: 'var(--fs-sm)',
              fontWeight: 600,
              color: 'var(--text-on-accent)',
              background: 'var(--hero-gradient)',
              border: 'none',
              borderRadius: '50px',
              cursor: 'pointer',
            }}
          >
            跳过并进入应用
          </button>
        </div>
      )}

      {/* 就绪模式（日常）：显示开始按钮 */}
      {step === 'done' && !loading && (
        <>
          <button
            onClick={handleStart}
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
        </>
      )}
    </div>
  )
}
