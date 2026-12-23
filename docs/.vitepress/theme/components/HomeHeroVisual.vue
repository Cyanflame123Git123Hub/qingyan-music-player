<script setup lang="ts">
import { withBase } from 'vitepress'

const tracks = [
  { title: '晚风与青焰', artist: '林间信', bg: 'linear-gradient(135deg,#0e7490,#164e63)', active: true },
  { title: '余烬 (Live)', artist: '顾城南', bg: 'linear-gradient(135deg,#9a3412,#431407)', active: false },
  { title: '七月的海', artist: '白昼乐队', bg: 'linear-gradient(135deg,#1e40af,#0f172a)', active: false },
  { title: '星河漫游', artist: '小野', bg: 'linear-gradient(135deg,#115e59,#042f2e)', active: false },
]
</script>

<template>
  <div class="qy-hero-visual" aria-hidden="true">
    <div class="qy-hero-glow" />
    <div class="qy-window">
      <div class="qy-window-bar">
        <i /><i /><i />
        <span>青焰音乐日记</span>
      </div>
      <div class="qy-now">
        <img class="qy-now-cover" :src="withBase('/logo.svg')" alt="" />
        <div class="qy-now-meta">
          <strong>晚风与青焰</strong>
          <span>林间信 · 夜行手记</span>
        </div>
        <div class="qy-eq"><i v-for="n in 5" :key="n" :style="{ '--i': n }" /></div>
      </div>
      <div class="qy-track"><div class="qy-track-fill" /></div>
      <div class="qy-controls">
        <span>⏮</span>
        <b>▶</b>
        <span>⏭</span>
      </div>
      <div class="qy-list">
        <div v-for="t in tracks" :key="t.title" class="qy-row" :class="{ active: t.active }">
          <i :style="{ background: t.bg }" />
          <span>{{ t.title }}</span>
          <em>{{ t.artist }}</em>
        </div>
      </div>
    </div>
  </div>
</template>
