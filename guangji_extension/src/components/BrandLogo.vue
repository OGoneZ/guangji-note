<script setup lang="ts">
import mark from '~/assets/logo.svg?raw'

withDefaults(defineProps<{
  size?: number
  iconOnly?: boolean
  subtitle?: boolean
}>(), { size: 32, iconOnly: false, subtitle: false })

// Only our checked-in, generated SVG is injected. Inline rendering also works
// inside the content script's shadow root without an external image request.
const symbol = mark.replace('width="48" height="48"', 'width="100%" height="100%"')
</script>

<template>
  <span class="inline-flex shrink-0 items-center gap-2">
    <span
      class="block shrink-0"
      :style="{ width: `${size}px`, height: `${size}px` }"
      :role="iconOnly ? 'img' : undefined"
      :aria-label="iconOnly ? '广记' : undefined"
      :aria-hidden="iconOnly ? undefined : true"
      v-html="symbol"
    />
    <span v-if="!iconOnly" class="leading-tight">
      <span class="block text-base font-semibold tracking-wider text-ink">广记</span>
      <span v-if="subtitle" class="mt-1 block text-xs text-gray-500">个人内容收藏库</span>
    </span>
  </span>
</template>
