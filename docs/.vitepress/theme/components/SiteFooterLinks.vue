<script setup lang="ts">
import { withBase } from 'vitepress'

const version = __DOCS_VERSION__
const ISSUES = 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player/issues'
</script>

<template>
  <div class="qy-footer-links">
    <nav aria-label="页脚导航">
      <a :href="withBase('/guide/getting-started')">使用指南</a>
      <a :href="withBase('/privacy')">隐私声明</a>
      <a :href="withBase('/changelog')">版本记录</a>
      <a :href="withBase('/feedback')">帮助与反馈</a>
      <a :href="ISSUES" target="_blank" rel="noreferrer">GitHub Issues</a>
    </nav>
    <span class="qy-footer-version">v{{ version }} · 本地优先 · 无遥测</span>
  </div>
</template>
