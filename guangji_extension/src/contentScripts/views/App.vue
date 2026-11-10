<script setup lang="ts">
import 'uno.css'
import { computed, ref } from 'vue'
import { sendMessage } from 'webext-bridge/content-script'
import BrandLogo from '~/components/BrandLogo.vue'
import type { CollectPageResult } from '~/logic/types'
import { PLATFORM_LABELS, detectPlatform } from '~/logic/platform'

const platform = detectPlatform(window.location.href)
const busy = ref(false)
const toast = ref<{ kind: 'ok' | 'err', text: string } | null>(null)

const label = computed(() => platform ? `收藏当前${PLATFORM_LABELS[platform]}页面到广记` : '')

async function trigger() {
  if (!platform || busy.value)
    return
  busy.value = true
  toast.value = null
  try {
    const res = await sendMessage('guangji-start', {
      url: window.location.href,
      title: document.title,
    }, 'background') as CollectPageResult
    toast.value = res.ok
      ? { kind: 'ok', text: res.task.message }
      : { kind: 'err', text: res.error }
  }
  catch (e) {
    toast.value = { kind: 'err', text: (e as Error).message }
  }
  finally {
    busy.value = false
    setTimeout(() => {
      toast.value = null
    }, 4000)
  }
}
</script>

<template>
  <div v-if="platform" class="guangji-fab fixed bottom-24 right-6 z-[2147483647] flex flex-col items-end gap-2 font-sans select-none">
    <div
      v-if="toast"
      class="text-xs px-3 py-2 rounded shadow max-w-[260px]"
      :class="toast.kind === 'ok' ? 'bg-green-600 text-white' : 'bg-red-600 text-white'"
    >
      {{ toast.text }}
    </div>
    <button
      class="flex items-center gap-2 px-3 py-2 rounded-full shadow-lg cursor-pointer border-none text-white text-sm font-medium bg-brand hover:bg-brand-strong disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand"
      :disabled="busy"
      :title="label"
      :aria-label="busy ? '正在收藏到广记' : label"
      @click="trigger"
    >
      <BrandLogo :size="24" icon-only />
      <span>{{ busy ? '提交中…' : '收藏到广记' }}</span>
    </button>
  </div>
</template>
