<script setup lang="ts">
import DefaultTheme from 'vitepress/theme'
import HomeHeroBadge from './components/HomeHeroBadge.vue'
import HomeHeroVisual from './components/HomeHeroVisual.vue'
import HomePlatforms from './components/HomePlatforms.vue'
import HomePreview from './components/HomePreview.vue'
import HomeCta from './components/HomeCta.vue'
import SiteFooterLinks from './components/SiteFooterLinks.vue'

const { Layout } = DefaultTheme
</script>

<template>
  <Layout>
    <template #home-hero-info-before>
      <HomeHeroBadge />
    </template>
    <template #home-hero-info-after>
      <HomePlatforms />
    </template>
    <template #home-hero-image>
      <HomeHeroVisual />
    </template>
    <template #home-hero-after>
      <HomePreview />
    </template>
    <template #home-features-after>
      <HomeCta />
    </template>
    <template #layout-bottom>
      <SiteFooterLinks />
    </template>
  </Layout>
</template>
