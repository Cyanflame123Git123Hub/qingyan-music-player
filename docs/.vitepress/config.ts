import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type HeadConfig } from 'vitepress'

/** 公开仓库地址：导航、社交链接与「编辑此页」共用 */
const REPO_URL = 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player'

/** 构建期读取 package.json 版本号，注入首页与页脚展示 */
const pkg = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf-8'),
) as { version: string }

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

/** 站点绝对地址：用于 canonical 与 Open Graph 图片，可用 DOCS_SITE_URL 覆盖 */
const SITE_URL = (process.env.DOCS_SITE_URL || 'https://cyanflame123git123hub.github.io/qingyan-music-player/').replace(
  /\/?$/,
  '/',
)

/** 将相对路径规范为站点绝对地址（供 OG / canonical 使用） */
function absoluteUrl(path: string): string {
  return `${SITE_URL}${path.replace(/^\/+/, '')}`
}

/** 构建结束后根据产物 HTML 生成 sitemap.xml（VitePress 1.6 未内置该功能） */
function writeSitemap(outDir: string): void {
  const entries: { loc: string; lastmod: string }[] = []
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) {
        walk(full, `${prefix}${name}/`)
        continue
      }
      if (!name.endsWith('.html') || name === '404.html') continue
      const pagePath = name === 'index.html' ? prefix : `${prefix}${name.replace(/\.html$/, '')}`
      entries.push({ loc: absoluteUrl(pagePath), lastmod: statSync(full).mtime.toISOString().slice(0, 10) })
    }
  }
  walk(outDir, '')
  entries.sort((a, b) => a.loc.localeCompare(b.loc))
  const lines = entries.map((e) => `  <url><loc>${e.loc}</loc><lastmod>${e.lastmod}</lastmod></url>`)
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${lines.join('\n')}\n</urlset>\n`
  writeFileSync(join(outDir, 'sitemap.xml'), xml, 'utf-8')
}

/** 站点副标题/分享摘要：同时用于 <meta name="description"> 与 og/twitter 卡片 */
const SITE_DESCRIPTION =
  '青焰音乐日记是一款本地优先的桌面音乐播放器：音乐库与歌词管理、听歌日记、金句卡片（静态图 / 动图 / 实况图 / 带原声短视频）、实时频谱与桌面背景，应用名、图标与主题均可自定义；无需账号，音频不上传。'

/** 结构化数据（schema.org SoftwareApplication）：帮助搜索引擎把站点识别为软件官网 */
const STRUCTURED_DATA = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: '青焰音乐日记',
  alternateName: 'Qingyan Music Player',
  applicationCategory: 'MultimediaApplication',
  operatingSystem: 'Windows, macOS, Linux',
  description: SITE_DESCRIPTION,
  url: SITE_URL,
  downloadUrl: `${REPO_URL}/releases/latest`,
  softwareVersion: pkg.version,
  inLanguage: 'zh-CN',
  screenshot: absoluteUrl('og-image.png'),
  isAccessibleForFree: true,
  license: 'https://opensource.org/licenses/MIT',
  author: { '@type': 'Organization', name: '青焰音乐日记', url: REPO_URL },
  publisher: { '@type': 'Organization', name: '青焰音乐日记', url: REPO_URL },
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'CNY' },
}

/** 构建结束后写入 robots.txt：显式声明站点可抓取并指向 sitemap */
function writeRobots(outDir: string): void {
  const content = `User-agent: *\nAllow: /\n\nSitemap: ${absoluteUrl('sitemap.xml')}\n`
  writeFileSync(join(outDir, 'robots.txt'), content, 'utf-8')
}

/**
 * 从 faq.md 的 `### 问题` 小节生成 FAQPage 结构化数据。
 * 直接解析文档而不是手写问答副本，避免文档更新后结构化数据与实际内容漂移。
 */
function buildFaqStructuredData(): Record<string, unknown> | null {
  try {
    const raw = readFileSync(fileURLToPath(new URL('../user/faq.md', import.meta.url)), 'utf-8')
    const body = raw.replace(/^---[\s\S]*?---\s*/, '')
    const blocks = body.split(/^### /m).slice(1)
    const mainEntity = blocks
      .map((block) => {
        const [heading, ...rest] = block.split('\n')
        // 答案取小节下第一个非标题、非引用的段落，去掉 markdown 标记与列表序号
        const answer = rest
          .join('\n')
          .split(/\n\s*\n/)
          .map((p) => p.trim())
          .find((p) => p.length > 0 && !p.startsWith('#') && !p.startsWith('>'))
        return {
          '@type': 'Question',
          name: heading.trim().replace(/[*`]/g, ''),
          acceptedAnswer: {
            '@type': 'Answer',
            text: (answer ?? '')
              .replace(/[*`]/g, '')
              .replace(/^\d+\.\s+/gm, '')
              .replace(/\n+/g, ' ')
              .trim(),
          },
        }
      })
      .filter((q) => q.name.length > 0 && q.acceptedAnswer.text.length > 0)

    if (mainEntity.length === 0) return null
    return { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity }
  } catch {
    // 文档结构调整或文件缺失时跳过 FAQ 结构化数据，不影响站点构建
    return null
  }
}

export default defineConfig({
  lang: 'zh-CN',
  title: '青焰音乐日记',
  titleTemplate: ':title | 青焰音乐日记',
  description: SITE_DESCRIPTION,
  base,
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}favicon.svg` }],
    ['link', { rel: 'apple-touch-icon', href: `${base}apple-touch-icon.png` }],
    ['meta', { name: 'theme-color', content: '#0e7490' }],
    ['meta', { name: 'author', content: 'Music Player Team' }],
    [
      'meta',
      {
        name: 'keywords',
        content:
          '青焰音乐日记,桌面音乐播放器,本地音乐播放器,音乐库,歌词,听歌日记,歌词卡片,实时频谱,桌面背景,应用品牌自定义,图标替换,Windows,macOS,Linux',
      },
    ],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: '青焰音乐日记' }],
    ['meta', { property: 'og:locale', content: 'zh_CN' }],
    ['meta', { property: 'og:title', content: '青焰音乐日记 · 本地优先的桌面音乐播放器' }],
    ['meta', { property: 'og:description', content: SITE_DESCRIPTION }],
    ['meta', { property: 'og:image', content: absoluteUrl('og-image.png') }],
    ['meta', { property: 'og:image:alt', content: '青焰音乐日记界面预览' }],
    ['meta', { property: 'og:image:width', content: '1200' }],
    ['meta', { property: 'og:image:height', content: '630' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    ['meta', { name: 'twitter:title', content: '青焰音乐日记 · 本地优先的桌面音乐播放器' }],
    ['meta', { name: 'twitter:description', content: SITE_DESCRIPTION }],
    ['meta', { name: 'twitter:image', content: absoluteUrl('og-image.png') }],
    ['script', { type: 'application/ld+json' }, JSON.stringify(STRUCTURED_DATA)],
  ],
  /** 每页注入 canonical 与 og:url，避免分享不同页面时都指向首页 */
  transformHead({ pageData }) {
    const cleanPath = pageData.relativePath
      .replace(/(^|\/)index\.md$/, '$1')
      .replace(/\.md$/, '')
    const url = absoluteUrl(cleanPath)
    return [
      ['link', { rel: 'canonical', href: url }],
      ['meta', { property: 'og:url', content: url }],
    ]
  },
  buildEnd(siteConfig) {
    writeSitemap(siteConfig.outDir)
    writeRobots(siteConfig.outDir)
  },
  // 逐页补充 og:url（社交平台据此归并分享来源），并只为常见问题页加 FAQPage 结构化数据
  transformHead({ pageData }) {
    const cleanPath = pageData.relativePath.replace(/(^|\/)index\.md$/, '').replace(/\.md$/, '')
    const extra: HeadConfig[] = [
      ['meta', { property: 'og:url', content: absoluteUrl(cleanPath) }],
    ]
    if (pageData.relativePath === 'faq.md') {
      const faq = buildFaqStructuredData()
      if (faq) extra.push(['script', { type: 'application/ld+json' }, JSON.stringify(faq)])
    }
    return extra
  },
  // 只构建 docs/user/，docs/ 下的架构文档与维护说明不会进入站点产物
  srcDir: 'user',
  lastUpdated: true,
  // 文档站只面向现代浏览器：显式指定字符串 target，避免 Vite 5 默认的
  // baseline 浏览器数组在当前 esbuild 版本下触发解构降级失败
  vite: {
    define: {
      __DOCS_VERSION__: JSON.stringify(pkg.version),
    },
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
    search: {
      provider: 'local',
      options: {
        translations: {
          button: { buttonText: '搜索文档', buttonAriaLabel: '搜索文档' },
          modal: {
            displayDetails: '显示详情',
            resetButtonTitle: '清除搜索',
            backButtonTitle: '关闭搜索',
            noResultsText: '没有找到相关结果',
            footer: {
              selectText: '选择',
              navigateText: '切换',
              closeText: '关闭',
              selectKeyAriaLabel: '回车',
              navigateUpKeyAriaLabel: '上箭头',
              navigateDownKeyAriaLabel: '下箭头',
              closeKeyAriaLabel: 'Esc',
            },
          },
        },
      },
    },
    outline: { level: [2, 3], label: '本页目录' },
    docFooter: { prev: '上一页', next: '下一页' },
    lastUpdated: { text: '最后更新' },
    returnToTopLabel: '回到顶部',
    sidebarMenuLabel: '菜单',
    darkModeSwitchLabel: '外观',
    lightModeSwitchTitle: '切换到浅色模式',
    darkModeSwitchTitle: '切换到深色模式',
    skipToContentLabel: '跳到正文',
    externalLinkIcon: true,
    notFound: {
      code: '404',
      title: '页面不存在',
      quote: '这个页面可能已被移动或删除，回到首页继续浏览吧。',
      linkLabel: '返回首页',
      linkText: '返回首页',
    },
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
