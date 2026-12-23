import { defineConfig } from 'vitepress'

/** 公开仓库地址：导航、社交链接与「编辑此页」共用 */
const REPO_URL = 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player'

/**
 * 文档站基路径。
 * GitHub Pages 项目站点默认部署在 `/qingyan-music-player/`；
 * 绑定自定义域名、本地直接预览构建产物或迁移到独立站点时，可用 `DOCS_BASE` 覆盖（例如 `DOCS_BASE=/`）。
 */
function normalizeBase(raw: string): string {
  const withLeadingSlash = raw.startsWith('/') ? raw : `/${raw}`
  return withLeadingSlash.endsWith('/') ? withLeadingSlash : `${withLeadingSlash}/`
}

const base = normalizeBase(process.env.DOCS_BASE || '/qingyan-music-player/')

export default defineConfig({
  lang: 'zh-CN',
  title: '青焰音乐日记',
  description: '本地优先的私人音乐空间：音乐库、歌词、听歌日记与可视化频谱',
  base,
  // 只构建 docs/user/，docs/ 下的架构文档与维护说明不会进入站点产物
  srcDir: 'user',
  lastUpdated: true,
  // 文档站只面向现代浏览器：显式指定字符串 target，避免 Vite 5 默认的
  // baseline 浏览器数组在当前 esbuild 版本下触发解构降级失败
  vite: {
    build: {
      target: 'es2022',
    },
  },
  themeConfig: {
    siteTitle: '青焰音乐日记',
    nav: [
      { text: '使用指南', link: '/guide/getting-started' },
      { text: '常见问题', link: '/faq' },
      { text: '隐私声明', link: '/privacy' },
      { text: '版本记录', link: '/changelog' },
      { text: '帮助与反馈', link: '/feedback' },
    ],
    sidebar: [
      {
        text: '开始使用',
        items: [
          { text: '快速开始', link: '/guide/getting-started' },
          { text: '音乐库、歌词与封面', link: '/guide/library' },
          { text: '播放、歌单与可视化', link: '/guide/playback' },
          { text: '听歌日记与金句卡片', link: '/guide/diary' },
          { text: '个性主题与个人中心', link: '/guide/personalization' },
          { text: '设置与数据管理', link: '/guide/settings-data' },
        ],
      },
      {
        text: '更多',
        items: [
          { text: '常见问题', link: '/faq' },
          { text: '隐私声明', link: '/privacy' },
          { text: '帮助与反馈', link: '/feedback' },
          { text: '版本记录', link: '/changelog' },
        ],
      },
    ],
    socialLinks: [{ icon: 'github', link: REPO_URL }],
    search: { provider: 'local' },
    outline: { level: [2, 3], label: '本页目录' },
    docFooter: { prev: '上一页', next: '下一页' },
    lastUpdated: { text: '最后更新' },
    editLink: {
      pattern: `${REPO_URL}/edit/main/docs/user/:path`,
      text: '在 GitHub 编辑此页',
    },
    footer: {
      message: '基于 MIT 协议开源',
      copyright: 'Copyright © 2026 Music Player Team',
    },
  },
})
