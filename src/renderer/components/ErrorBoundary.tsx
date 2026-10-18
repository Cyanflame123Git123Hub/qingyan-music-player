import { Component, type ReactNode } from 'react'
import { Icon } from '@/components/Icon'

interface ErrorBoundaryProps {
  children: ReactNode
}

interface ErrorBoundaryState {
  hasError: boolean
  error: Error | null
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error }
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: null })
    window.location.reload()
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100vh',
          background: 'var(--bg-primary, #121212)',
          color: 'var(--text-primary, #fff)',
          fontFamily: 'inherit',
          gap: 16,
          padding: 24,
          textAlign: 'center',
        }}>
          <Icon name="Music" size="xl" style={{ opacity: 0.5 }} />
          <h2 style={{ margin: 0, fontSize: 'var(--fs-xl)', fontWeight: 600 }}>音频加载出错</h2>
          <p style={{ margin: 0, fontSize: 'var(--fs-body)', color: 'var(--text-secondary, #aaa)', maxWidth: 400, lineHeight: 1.6 }}>
            {this.state.error?.message || '播放音乐时发生未知错误，请重试。'}
          </p>
          <button
            onClick={this.handleRetry}
            style={{
              marginTop: 8,
              padding: '10px 28px',
              borderRadius: 24,
              border: 'none',
              background: 'var(--accent, #e91e63)',
              color: 'var(--text-on-accent)',
              fontSize: 'var(--fs-body)',
              fontWeight: 600,
              cursor: 'pointer',
              transition: 'opacity var(--transition-fast)',
            }}
            onMouseEnter={(e) => (e.currentTarget.style.opacity = '0.85')}
            onMouseLeave={(e) => (e.currentTarget.style.opacity = '1')}
          >
            重试
          </button>
        </div>
      )
    }

    return this.props.children
  }
}
