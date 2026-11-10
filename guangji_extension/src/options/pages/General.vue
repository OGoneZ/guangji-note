<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { getModelsByProvider, getProviders, ping } from '~/logic/api'
import { settings, settingsReady } from '~/logic/storage'
import { type Model, NOTE_STYLES, type Provider } from '~/logic/types'

const providers = ref<Provider[]>([])
const models = ref<Model[]>([])
const status = ref<{ kind: 'idle' | 'ok' | 'err', text: string }>({ kind: 'idle', text: '' })
const loading = ref(false)
const modelsLoading = ref(false)
const modelsError = ref('')
const loaded = ref(false)
const modelsReady = ref(false)
let initialized = false
let modelRequest = 0
let providerRequest = 0
const canNote = computed(() => loaded.value && !loading.value && modelsReady.value && models.value.some(model => model.model_name === settings.value.modelName))

async function refresh() {
  const token = ++providerRequest
  loading.value = true
  loaded.value = false
  status.value = { kind: 'idle', text: '' }
  try {
    const rows = (await getProviders()).filter(provider => provider.enabled === 1 && provider.configured)
    if (token !== providerRequest)
      return
    providers.value = rows
    loaded.value = true
    if (settings.value.providerId && !rows.some(provider => provider.id === settings.value.providerId)) {
      settings.value.providerId = ''
      settings.value.modelName = ''
    }
    await refreshModels(settings.value.providerId)
    if (token === providerRequest)
      status.value = { kind: 'ok', text: `已加载 ${providers.value.length} 个可用模型服务` }
  }
  catch (e) {
    if (token === providerRequest)
      status.value = { kind: 'err', text: `加载失败：${(e as Error).message}` }
  }
  finally {
    if (token === providerRequest)
      loading.value = false
  }
}

async function refreshModels(providerId: string) {
  const token = ++modelRequest
  modelsReady.value = false
  modelsError.value = ''
  models.value = []
  if (!providerId) {
    modelsLoading.value = false
    return
  }
  modelsLoading.value = true
  try {
    const rows = await getModelsByProvider(providerId)
    if (token !== modelRequest || settings.value.providerId !== providerId)
      return
    models.value = rows
    modelsReady.value = true
    if (!rows.some(model => model.model_name === settings.value.modelName))
      settings.value.modelName = ''
  }
  catch (e) {
    if (token === modelRequest)
      modelsError.value = `无法读取模型：${(e as Error).message}`
  }
  finally {
    if (token === modelRequest)
      modelsLoading.value = false
  }
}

async function testConnection() {
  status.value = { kind: 'idle', text: '正在测试…' }
  const ok = await ping()
  status.value = ok ? { kind: 'ok', text: '后端连通 ✓' } : { kind: 'err', text: '无法连接后端，请检查地址、端口与 CORS' }
}

watch(() => settings.value?.providerId, (id) => {
  if (!initialized)
    return
  settings.value.modelName = ''
  void refreshModels(id)
}, { flush: 'sync' })
watch(() => settings.value?.backendUrl, () => {
  if (!initialized)
    return
  providerRequest++
  modelRequest++
  loaded.value = false
  modelsReady.value = false
  modelsLoading.value = false
  loading.value = false
  providers.value = []
  models.value = []
  status.value = { kind: 'idle', text: '地址已更改，请刷新模型服务与模型。' }
})
onMounted(async () => {
  await settingsReady
  initialized = true
  if (settings.value.backendUrl)
    await refresh()
})
</script>

<template>
  <div class="p-6 max-w-2xl">
    <h1 class="text-xl font-bold mb-4">
      连接与收藏偏好
    </h1>

    <section class="section-card">
      <h2 class="font-semibold">
        后端地址
      </h2>
      <div class="flex gap-2">
        <input v-model="settings.backendUrl" class="input flex-1" placeholder="http://localhost:8483">
        <button class="btn-secondary" @click="testConnection">
          测试连通
        </button>
        <button class="btn-secondary" :disabled="loading" @click="refresh">
          {{ loading ? '加载中…' : '刷新' }}
        </button>
      </div>
      <div
        v-if="status.text"
        :role="status.kind === 'err' ? 'alert' : 'status'"
        class="text-xs"
        :class="{
          'text-green-700': status.kind === 'ok',
          'text-red-600': status.kind === 'err',
          'text-gray-500': status.kind === 'idle',
        }"
      >
        {{ status.text }}
      </div>
      <p class="text-xs text-gray-500">
        默认 http://localhost:8483 — 需要在该地址先跑起 广记 后端
      </p>
      <label class="flex flex-col gap-1 text-sm">
        收藏库网页地址（可选）
        <input v-model="settings.libraryUrl" class="input" placeholder="留空时使用后端地址">
      </label>
    </section>

    <section class="section-card">
      <p class="text-xs text-gray-500">
        模型服务与语音转写配置和网页共用；以下默认选项仅用于此扩展，即时保存。
      </p>
      <h2 class="font-semibold">
        默认模型服务与模型
      </h2>
      <label class="flex flex-col gap-1 text-sm">
        <span class="text-gray-600">模型服务</span>
        <select v-model="settings.providerId" class="input" :disabled="!loaded || loading">
          <option value="">— 选择模型服务 —</option>
          <option v-for="p in providers" :key="p.id" :value="p.id">
            {{ p.name }} <span v-if="p.type === 'built-in'">(内置)</span>
          </option>
        </select>
      </label>
      <label class="flex flex-col gap-1 text-sm">
        <span class="text-gray-600">模型</span>
        <select v-model="settings.modelName" class="input" :disabled="!loaded || loading || !settings.providerId || modelsLoading || !modelsReady">
          <option value="">— 选择模型 —</option>
          <option v-for="m in models" :key="m.model_name" :value="m.model_name">{{ m.model_name }}</option>
        </select>
        <span v-if="modelsReady && settings.providerId && models.length === 0" class="text-xs text-amber-700">
          该模型服务还没添加可用模型，去「模型模型服务」页编辑
        </span>
      </label>
      <p v-if="modelsLoading" role="status" class="text-xs text-gray-500">
        读取模型…
      </p>
      <p v-if="modelsError" role="alert" class="text-xs text-red-600">
        {{ modelsError }} <button class="btn-secondary" @click="refreshModels(settings.providerId)">
          重试读取
        </button>
      </p>
    </section>

    <section class="section-card">
      <h2 class="font-semibold">
        收藏默认设置
      </h2>
      <label class="flex items-center gap-2 text-sm">
        <input
          type="checkbox" :checked="settings.archiveOnCollect ?? true"
          @change="settings.archiveOnCollect = ($event.target as HTMLInputElement).checked"
        >
        保存本地副本
      </label>
      <label class="flex items-center gap-2 text-sm">
        <input
          type="checkbox" :checked="canNote && (settings.noteOnCollect ?? true)" :disabled="!canNote"
          @change="settings.noteOnCollect = ($event.target as HTMLInputElement).checked"
        >
        已选择模型时同时生成 AI 笔记
      </label>
      <div class="grid grid-cols-2 gap-3 text-sm">
        <label class="flex flex-col gap-1">
          <span>归档画质</span>
          <select
            :value="settings.archiveQuality ?? ''" class="input"
            @change="settings.archiveQuality = ($event.target as HTMLSelectElement).value as typeof settings.archiveQuality"
          >
            <option value="">跟随服务端</option>
            <option value="720p">720p</option>
            <option value="1080p">1080p</option>
            <option value="original">原始画质</option>
          </select>
        </label>
        <label class="flex flex-col gap-1">
          <span>笔记风格</span>
          <select v-model="settings.style" class="input">
            <option v-for="style in NOTE_STYLES" :key="style.value" :value="style.value">{{ style.label }}</option>
          </select>
        </label>
      </div>
    </section>
  </div>
</template>
