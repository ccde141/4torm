<script setup lang="ts">
import { withBase } from 'vitepress'

const props = defineProps<{
  src: string
  caption?: string
}>()
</script>

<template>
  <figure class="doc-video">
    <video
      :src="withBase(props.src)"
      autoplay
      loop
      muted
      playsinline
      controls
      preload="metadata"
    />
    <figcaption v-if="props.caption">{{ props.caption }}</figcaption>
  </figure>
</template>
