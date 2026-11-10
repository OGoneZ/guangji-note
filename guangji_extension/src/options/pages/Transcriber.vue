<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import RemoteAsrFields from './RemoteAsrFields.vue'
import LibrarySelect from '~/components/LibrarySelect.vue'
import {
  downloadTranscriberModel,
  getTranscriberConfig,
  getTranscriberModelsStatus,
  setTranscriberConfig,
} from '~/logic/api'
import type {
  RemoteAsrConfig,
  TranscriberConfig,
  TranscriberModelsStatus,
  TranscriberType,
  WhisperModelSize,
  WhisperModelStatus,
} from '~/logic/types'

const config = ref<TranscriberConfig | null>(null)
const remoteTesting = ref(false)
const remote = ref<RemoteAsrConfig>({ url: '', api_key: '', protocol: 'custom', model: '', language: '', timeout: 1800, timestamps: false, diarization: false, trust_env: true, chunk_seconds: 60, max_upload_bytes: 8388608 })
const status = ref<TranscriberModelsStatus | null>(null)

const selType = ref<TranscriberType>('fast-whisper')
const selSize = ref<WhisperModelSize>('medium')

const loading = ref(false)
const saving = ref(false)
const configError = ref('')
const modelsError = ref('')
const downloading = ref('')
let pollTimer: ReturnType<typeof setTimeout> | undefined
let closed = false
const message = ref<{ kind: 'ok' | 'err' | 'idle', text: string }>({ kind: 'idle', text: '' })

const isWhisperLike = computed(() => selType.value === 'fast-whisper' || selType.value === 'mlx-whisper')

async function refreshModels() {
  clearTimeout(pollTimer)
  try {
    status.value = await getTranscriberModelsStatus()
    modelsError.value = ''
  }
  catch (e) { modelsError.value = `无法读取下载状态：${(e as Error).message}` }
  if (!closed && (modelsError.value || [...(status.value?.whisper ?? []), ...(status.value?.mlx_whisper ?? [])].some(row => row.downloading)))
    pollTimer = setTimeout(refreshModels, 3000)
}

async function refresh() {
  loading.value = true
  configError.value = ''
  try {
    const cfg = await getTranscriberConfig()
    config.value = cfg
    remote.value = { ...remote.value, ...cfg.remote, api_key: '' }
    selType.value = cfg.transcriber_type
    if (cfg.whisper_model_size)
      selSize.value = cfg.whisper_model_size
  }
  catch (e) { configError.value = `读取配置失败：${(e as Error).message}` }
  finally { loading.value = false }
  if (config.value && isWhisperLike.value)
    await refreshModels()
}

async function save() {
  if (!config.value || configError.value || loading.value || saving.value)
    return
  saving.value = true
  message.value = { kind: 'idle', text: '保存中…' }
  try {
    const cfg = await setTranscriberConfig(selType.value, isWhisperLike.value ? selSize.value : undefined, selType.value === 'remote-asr' ? remote.value : undefined)
    config.value = cfg
    remote.value = { ...remote.value, ...cfg.remote, api_key: '', clear_api_key: false }
    message.value = { kind: 'ok', text: '转写配置已保存，后续任务使用新配置。' }
  }
  catch (e) {
    message.value = { kind: 'err', text: `保存失败：${(e as Error).message}` }
  }
  finally {
    saving.value = false
  }
}

async function triggerDownload(size: WhisperModelSize) {
  if (downloading.value || configError.value)
    return
  downloading.value = size
  try {
    await downloadTranscriberModel(size, selType.value === 'mlx-whisper' ? 'mlx-whisper' : 'fast-whisper')
    message.value = { kind: 'ok', text: `已开始下载 ${size}` }
    await refreshModels()
  }
  catch (e) {
    message.value = { kind: 'err', text: `触发下载失败：${(e as Error).message}` }
  }
  finally { downloading.value = '' }
}

const currentSizeStatus = computed<WhisperModelStatus[]>(() => {
  if (!status.value)
    return []
  return selType.value === 'mlx-whisper' ? status.value.mlx_whisper : status.value.whisper
})

onMounted(refresh)
onUnmounted(() => {
  closed = true
  clearTimeout(pollTimer)
})
</script>

<template>
  <div class="p-6 max-w-3xl">
    <h1 class="text-xl font-bold mb-1">
      语音转写
    </h1>
    <p class="text-xs text-gray-500 mb-4">
      优先使用平台字幕，没有字幕时使用此处配置。自定义服务无需下载本地模型。
    </p>

    <div v-if="configError" role="alert" class="mb-3 text-sm text-red-600">
      {{ configError }} <button class="btn-secondary" :disabled="loading" @click="refresh">
        重试读取
      </button>
    </div>
    <p v-if="message.text" :role="message.kind === 'err' ? 'alert' : 'status'" class="mb-3 text-sm" :class="message.kind === 'err' ? 'text-red-600' : 'text-gray-600'">
      {{ message.text }}
    </p>
    <div v-if="loading" role="status" class="text-sm text-gray-500">
      加载中…
    </div>

    <fieldset v-else-if="config" :disabled="saving || remoteTesting || !!configError" class="min-w-0">
      <section class="section-card">
        <h2 class="font-semibold">
          引擎
        </h2>
        <LibrarySelect v-model="selType" aria-label="转写方式" :options="config.available_types.map(opt => ({ value: opt.value, label: opt.value === 'remote-asr' ? '自定义语音服务' : opt.label }))" :disabled="saving || remoteTesting || !!configError" />
        <p v-if="selType === 'mlx-whisper' && !config.mlx_whisper_available" class="text-xs text-red-600">
          当前后端没有装 mlx_whisper 包（仅 macOS 可用）。如果不是 Mac，请改用 fast-whisper / Groq / 必剪 / 快手。
        </p>
      </section>

      <RemoteAsrFields v-if="selType === 'remote-asr'" v-model="remote" @testing="remoteTesting = $event" />

      <section v-if="isWhisperLike" class="section-card">
        <h2 class="font-semibold">
          Whisper 模型大小
        </h2>
        <LibrarySelect v-model="selSize" aria-label="Whisper 模型规格" :options="config.whisper_model_sizes.map(value => ({ value, label: value }))" :disabled="saving || remoteTesting || !!configError" />

        <h3 class="text-sm font-medium mt-2">
          下载状态
        </h3>
        <p v-if="modelsError" role="alert" class="text-xs text-red-600">
          {{ modelsError }} <button class="btn-secondary" @click="refreshModels">
            重试读取状态
          </button>
        </p>
        <table class="text-sm w-full">
          <thead>
            <tr class="text-left text-gray-500">
              <th class="py-1 font-normal">
                模型
              </th>
              <th class="py-1 font-normal">
                本地
              </th>
              <th class="py-1 font-normal">
                操作
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in currentSizeStatus" :key="row.model_size" class="border-t">
              <td class="py-1">
                {{ row.model_size }}
              </td>
              <td class="py-1">
                <span v-if="row.downloaded" class="tag bg-green-100 text-green-700">已下载</span>
                <span v-else-if="row.downloading" class="tag bg-yellow-100 text-yellow-700">下载中…</span>
                <span v-else-if="row.failed" class="tag bg-red-100 text-red-700" :title="row.error">下载失败：{{ row.error || '请重试' }}</span>
                <span v-else class="tag bg-gray-100 text-gray-500">未下载</span>
              </td>
              <td class="py-1">
                <button
                  v-if="!row.downloaded && !row.downloading"
                  class="btn-secondary"
                  :disabled="!!downloading || !!modelsError"
                  @click="triggerDownload(row.model_size)"
                >
                  {{ downloading === row.model_size ? '正在开始…' : row.failed ? '重试下载' : '下载' }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </section>

      <section class="flex items-center gap-3">
        <button class="btn-primary" :disabled="saving" @click="save">
          {{ saving ? '保存中…' : '保存转写配置' }}
        </button>
        <button class="btn-secondary" @click="refresh">
          刷新
        </button>
      </section>
    </fieldset>
  </div>
</template>
