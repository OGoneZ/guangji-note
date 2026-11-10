<script setup lang="ts">
defineProps<{
  name: 'settings' | 'models' | 'microphone' | 'link' | 'activity' | 'check'
}>()
const paths = {
  settings: ['M4 7h16M4 17h16M8 4v6M16 14v6'],
  models: [
    'M8 3v3m8-3v3M8 18v3m8-3v3M3 8h3m-3 8h3m12-8h3m-3 8h3',
    'M6 6h12v12H6zM10 10h4v4h-4z',
  ],
  microphone: [
    'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z',
    'M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8',
  ],
  link: [
    'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2',
    'M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  ],
  activity: ['M3 12h4l3-8 4 16 3-8h4'],
  check: ['m5 12 4 4L19 6'],
}
</script>

<template>
  <svg
    viewBox="0 0 24 24"
    width="18"
    height="18"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path v-for="(path, index) in paths[name]" :key="index" :d="path" />
  </svg>
</template>
