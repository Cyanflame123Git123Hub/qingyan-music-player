<script setup lang="ts">
import { withBase } from 'vitepress'

const RELEASES = 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player/releases/latest'
</script>

<template>
  <section class="qy-section qy-cta-section">
    <div class="qy-cta">
      <div class="qy-cta-copy">
        <h2 class="qy-section-title">三分钟开始你的本地音乐空间</h2>
        <p class="qy-section-sub">下载安装包 → 添加音乐文件夹 → 自动扫描入库</p>
        <div class="qy-cta-actions">
          <a class="qy-btn qy-btn-primary" :href="RELEASES" target="_blank" rel="noreferrer">下载最新版</a>
          <a class="qy-btn qy-btn-ghost" :href="withBase('/guide/getting-started')">查看快速开始</a>
        </div>
        <div class="qy-cta-links">
          <a :href="RELEASES" target="_blank" rel="noreferrer">GitHub Releases</a>
          <a :href="withBase('/feedback')">帮助与反馈</a>
          <a :href="withBase('/changelog')">更新日志</a>
        </div>
      </div>
      <div class="qy-cta-steps">
        <div><b>01</b><span>下载对应平台的安装包并完成安装</span></div>
        <div><b>02</b><span>在「设置 → 音乐文件夹」添加本地目录</span></div>
        <div><b>03</b><span>等待自动扫描入库，即可开始播放与记录</span></div>
      </div>
    </div>
  </section>
</template>
