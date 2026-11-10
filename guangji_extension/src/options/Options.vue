<script setup lang="ts">
import { computed, ref } from 'vue'
import GeneralPage from './pages/General.vue'
import ProvidersPage from './pages/Providers.vue'
import TranscriberPage from './pages/Transcriber.vue'
import DownloaderPage from './pages/Downloader.vue'
import MonitorPage from './pages/Monitor.vue'
import AppIcon from '~/components/AppIcon.vue'
import BrandLogo from '~/components/BrandLogo.vue'
import { settings } from '~/logic/storage'

const TABS = [
  { id: 'general', label: '连接与收藏偏好', icon: 'settings', component: GeneralPage },
  { id: 'providers', label: '模型服务', icon: 'models', component: ProvidersPage },
  { id: 'transcriber', label: '语音转写', icon: 'microphone', component: TranscriberPage },
  { id: 'downloader', label: '平台连接', icon: 'link', component: DownloaderPage },
  { id: 'monitor', label: '运行状态', icon: 'activity', component: MonitorPage },
] as const

const activeTab = ref<typeof TABS[number]['id']>('general')
const ActiveComponent = computed(() => TABS.find(t => t.id === activeTab.value)?.component ?? GeneralPage)
</script>

<template>
  <div class="flex flex-col md:flex-row h-screen bg-canvas text-ink">
    <aside class="w-full md:w-56 shrink-0 border-r border-line bg-shell flex flex-col">
      <div class="px-4 py-5 border-b border-line">
        <BrandLogo :size="36" />
        <div class="mt-3 text-xs text-gray-600">
          浏览器扩展设置
        </div>
      </div>
      <nav class="flex md:block overflow-auto py-2">
        <button
          v-for="tab in TABS"
          :key="tab.id"
          class="shrink-0 md:w-full text-left px-4 py-2 text-sm flex items-center gap-2 hover:bg-gray-100"
          :class="activeTab === tab.id ? 'bg-brand-soft text-brand-strong font-medium border-l-2 border-brand' : 'text-gray-700'"
          :aria-current="activeTab === tab.id ? 'page' : undefined"
          @click="activeTab = tab.id"
        >
          <AppIcon :name="tab.icon" class="shrink-0" />
          <span>{{ tab.label }}</span>
        </button>
      </nav>
      <div class="px-4 py-2 text-xs text-gray-400 border-t">
        v0.1.0
      </div>
    </aside>

    <main class="min-w-0 flex-1 overflow-auto">
      <KeepAlive><component :is="ActiveComponent" :key="activeTab === 'general' ? activeTab : `${activeTab}:${settings.backendUrl}`" /></KeepAlive>
    </main>
  </div>
</template>

<style>
.btn-primary { @apply bg-brand text-white px-3 py-1.5 rounded hover:bg-brand-strong disabled:bg-gray-400 disabled:cursor-not-allowed text-sm; }
.btn-secondary { @apply bg-gray-100 text-gray-700 px-3 py-1 rounded hover:bg-gray-200 text-sm disabled:opacity-50; }
.btn-danger { @apply bg-red-500 text-white px-3 py-1 rounded hover:bg-red-600 text-sm disabled:opacity-50; }
.tag { @apply text-xs px-1.5 py-0.5 rounded; }
.input { @apply border rounded px-2 py-1 text-sm; }
.section-card { @apply bg-white border rounded p-4 mb-4 flex flex-col gap-3; }
</style>
