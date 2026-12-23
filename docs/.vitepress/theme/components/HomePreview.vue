<script setup lang="ts">
import { withBase } from 'vitepress'

const version = __DOCS_VERSION__
const RELEASES = 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player/releases'

/** 按版本号拼出各平台安装包的直链（需该 Release 已上传对应资产） */
function assetUrl(ext: string): string {
  return `${RELEASES}/download/v${version}/qingyan-music-player-setup-${version}.${ext}`
}

const platforms = [
  {
    src: '/previews/windows.svg',
    alt: 'Windows 版音乐库界面预览',
    title: 'Windows 版',
    tag: 'Windows x64 · .exe',
    desc: '安装包（NSIS），微软雅黑与系统窗口按钮，支持 Windows 10/11。',
    action: '下载 Windows 版',
    url: assetUrl('exe'),
  },
  {
    src: '/previews/macos.svg',
    alt: 'macOS 版听歌日记界面预览',
    title: 'macOS 版',
    tag: 'macOS arm64 · .dmg',
    desc: 'Apple Silicon 磁盘映像，苹方字体与 macOS 红黄绿窗口控件。',
    action: '下载 macOS 版',
    url: assetUrl('dmg'),
  },
  {
    src: '/previews/linux.svg',
    alt: 'Linux 版频谱可视化界面预览',
    title: 'Linux 版',
    tag: 'Linux x64 · .AppImage',
    desc: '单文件 AppImage，Noto Sans 字体，赋予可执行权限后即可运行。',
    action: '下载 Linux 版',
    url: assetUrl('AppImage'),
  },
]
</script>

<template>
  <section class="qy-section">
    <div class="qy-section-inner">
      <h2 class="qy-section-title">平台与界面预览</h2>
      <p class="qy-section-sub">同一套界面按系统适配字体与窗口样式；选择你的平台，一张图对应一个安装包。</p>
      <div class="qy-preview-grid">
        <figure v-for="p in platforms" :key="p.title" class="qy-preview-card">
          <div class="qy-preview-media">
            <img
              :src="withBase(p.src)"
              :alt="p.alt"
              width="960"
              height="600"
              loading="lazy"
              decoding="async"
            />
            <span class="qy-preview-tag">{{ p.tag }}</span>
          </div>
          <figcaption>
            <strong>{{ p.title }}</strong>
            <span>{{ p.desc }}</span>
            <a class="qy-download-btn" :href="p.url" target="_blank" rel="noreferrer">
              {{ p.action }}
              <span aria-hidden="true">↓</span>
            </a>
          </figcaption>
        </figure>
      </div>
    </div>
  </section>
</template>
