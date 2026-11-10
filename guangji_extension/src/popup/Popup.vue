<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { sendMessage } from 'webext-bridge/popup'
import LibrarySelect from '~/components/LibrarySelect.vue'
import BrandLogo from '~/components/BrandLogo.vue'
import { type CollectionPreview, collectionDetailUrl, getTaskStatus, isModelConfigured, listLibraryCollections, previewLibraryCollection } from '~/logic/api'
import { collectionPlatform } from '~/logic/platform'
import { settings, settingsReady, tasks, tasksReady, upsertTask } from '~/logic/storage'
import { getTaskDisplayTitle } from '~/logic/task-display'
import type { CollectPageResult, TaskRecord } from '~/logic/types'

const tab = ref<{ url?: string, title?: string }>()
const platform = computed(() => collectionPlatform(tab.value?.url ?? ''))
const collections = ref<{ id: string, name: string }[]>([])
const collectionId = ref('')
const archive = ref(true)
const note = ref(false)
const verifiedModel = ref('')
const modelError = ref('')
const modelChecking = ref(false)
const modelSelection = () => JSON.stringify([settings.value.backendUrl, settings.value.providerId, settings.value.modelName])
const canNote = computed(() => Boolean(verifiedModel.value && verifiedModel.value === modelSelection()))
async function verifyModel() {
  const selection = modelSelection()
  modelChecking.value = true
  modelError.value = ''
  verifiedModel.value = ''
  try {
    if (await isModelConfigured(settings.value.providerId, settings.value.modelName)) {
      if (selection === modelSelection())
        verifiedModel.value = selection
    }
    else if (settings.value.providerId && settings.value.modelName) {
      modelError.value = '所选模型已不可用，请在设置中重新选择。'
    }
  }
  catch { modelError.value = '暂时无法验证模型配置。仍可收藏，或重试后生成笔记。' }
  finally { modelChecking.value = false }
  return canNote.value
}
const submitting = ref(false)
const error = ref('')
const collectionError = ref(false)
const preview = ref<CollectionPreview>()
const previewError = ref('')
const existing = computed(() => preview.value?.existing)
const canArchive = computed(() => (preview.value?.kind !== 'link' || preview.value?.platform === 'xiaohongshu')
  && !['ready', 'queued', 'running', 'verifying'].includes(existing.value?.archive_status ?? ''))
const canGenerate = computed(() => canNote.value && (preview.value?.kind !== 'link' || preview.value?.platform === 'xiaohongshu')
  && !['ready', 'queued', 'running'].includes(existing.value?.note_status ?? ''))
const existingUrl = computed(() => existing.value ? collectionDetailUrl(existing.value.id) : undefined)
const showMissing = computed(() => (archive.value && canArchive.value) || (note.value && canGenerate.value))

async function loadPreview() {
  const url = tab.value?.url
  if (!url || !platform.value)
    return
  previewError.value = ''
  try {
    preview.value = await previewLibraryCollection(url)
  }
  catch (reason) { previewError.value = (reason as Error).message }
}
const active = ref<TaskRecord>()
const warnings = ref<string[]>([])
const detailUrl = computed(() => active.value ? collectionDetailUrl(active.value.taskId) : undefined)
let pollTimer: ReturnType<typeof setTimeout> | undefined
let closed = false

async function loadCollections() {
  collectionError.value = false
  try {
    collections.value = await listLibraryCollections()
  }
  catch { collectionError.value = true }
}

async function poll(id: string) {
  try {
    const result = await getTaskStatus(id)
    if (closed || active.value?.taskId !== id)
      return
    active.value = { ...active.value, status: result.status, message: result.message, updatedAt: Date.now() }
    upsertTask(active.value)
    if (result.status === 'SUCCESS' || result.status === 'FAILED')
      return
  }
  catch {
    if (closed || active.value?.taskId !== id)
      return
    active.value = { ...active.value, message: '收藏已保存，正在重新连接处理队列' }
  }
  pollTimer = setTimeout(() => poll(id), 3000)
}

function show(task: TaskRecord, refresh: boolean) {
  clearTimeout(pollTimer)
  active.value = task
  if (refresh || (task.status !== 'SUCCESS' && task.status !== 'FAILED'))
    void poll(task.taskId)
}

async function collect(mode: 'save' | 'organize' | 'missing') {
  if (!tab.value?.url || !platform.value || !preview.value || submitting.value)
    return
  submitting.value = true
  error.value = ''
  warnings.value = []
  try {
    if (mode !== 'organize' && note.value && !await verifyModel()) {
      note.value = false
      throw new Error(`${modelError.value || '请选择可用模型后再生成笔记'} 已取消本次笔记选项，可再次点击只收藏。`)
    }
    const result = await sendMessage('guangji-start', {
      url: tab.value.url,
      title: tab.value.title,
      archive: mode !== 'organize' && archive.value && canArchive.value,
      note: mode !== 'organize' && note.value && canGenerate.value,
      collectionId: mode !== 'missing' ? collectionId.value : undefined,
    }, 'background') as CollectPageResult
    if (result.ok) {
      warnings.value = result.warnings
      show(result.task, false)
      void loadPreview()
    }
    else {
      error.value = result.error
    }
  }
  catch (reason) { error.value = (reason as Error).message }
  finally { submitting.value = false }
}

function openOptions() {
  void browser.runtime.openOptionsPage()
}

onMounted(async () => {
  await Promise.all([settingsReady, tasksReady])
  archive.value = settings.value.archiveOnCollect ?? true
  try {
    const [current] = await browser.tabs.query({ active: true, currentWindow: true })
    tab.value = current
  }
  catch { error.value = '无法读取当前页面' }
  void loadCollections()
  void loadPreview()
  await verifyModel()
  note.value = canNote.value && (settings.value.noteOnCollect ?? true)
  const previous = tasks.value.find(task => task.videoUrl === tab.value?.url)
  if (previous)
    show(previous, true)
})

onUnmounted(() => {
  closed = true
  clearTimeout(pollTimer)
})
</script>

<template>
  <main class="w-[360px] p-4 text-sm text-ink flex flex-col gap-3 bg-canvas">
    <header class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <BrandLogo :size="28" /><PlatformBadge :platform="platform" />
      </div>
      <button type="button" class="text-xs text-gray-600 underline" @click="openOptions">
        设置
      </button>
    </header>
    <p class="break-words">
      {{ tab?.title || tab?.url || '当前没有可收藏的网页' }}
    </p>
    <p v-if="platform && !preview && !previewError" class="text-xs text-gray-600" role="status">
      正在识别链接…
    </p>
    <p v-if="previewError" class="text-xs text-red-700" role="alert">
      {{ previewError }} <button type="button" class="underline" @click="loadPreview">
        重新识别
      </button>
    </p>
    <div v-if="existing" class="text-xs text-gray-700">
      {{ existing.trashed ? '这条收藏在回收站里' : '这条内容已在收藏库' }}
      <a v-if="existingUrl" :href="existingUrl" target="_blank" rel="noreferrer" class="text-brand underline">打开已有收藏</a>
    </div>
    <fieldset class="rounded border p-3 flex flex-col gap-3" :disabled="!platform || submitting">
      <legend class="px-1 text-xs text-gray-600">
        收藏选项
      </legend>
      <label class="flex items-center gap-2">
        收藏夹
        <LibrarySelect v-model="collectionId" class="flex-1" aria-label="收藏夹" :options="[{ value: '', label: '未分类' }, ...collections.map(folder => ({ value: folder.id, label: folder.name }))]" :disabled="!platform || submitting" />
      </label>
      <p v-if="collectionError" class="text-xs text-amber-800">
        暂时无法读取收藏夹。<button type="button" class="underline" @click="loadCollections">
          重试
        </button>
      </p>
      <label class="flex items-center gap-2"><input :checked="archive && canArchive" type="checkbox" :disabled="!canArchive" @change="archive = ($event.target as HTMLInputElement).checked">保存本地副本</label>
      <label class="flex items-center gap-2"><input :checked="note && canGenerate" type="checkbox" :disabled="!canGenerate" @change="note = ($event.target as HTMLInputElement).checked">同时生成 AI 笔记</label>
      <p v-if="!canNote" class="text-xs text-gray-600">
        {{ modelChecking ? '正在验证模型…' : modelError || '在设置中选择模型后可生成笔记。' }}
        <button v-if="modelError" type="button" class="underline" :disabled="modelChecking" @click="verifyModel">
          重试验证
        </button>
      </p>
      <button
        type="button" class="rounded bg-brand hover:bg-brand-strong px-3 py-2 text-white disabled:opacity-50"
        :disabled="!preview || submitting || (!!existing && !existing.trashed && !collectionId)"
        @click="collect(existing ? 'organize' : 'save')"
      >
        {{ submitting ? '正在收藏…' : existing?.trashed ? '恢复收藏' : existing ? '加入所选收藏夹' : '收藏当前页' }}
      </button>
      <button
        v-if="existing && showMissing" type="button" class="rounded border px-3 py-2"
        :disabled="submitting" @click="collect('missing')"
      >
        补做选中的步骤
      </button>
    </fieldset>
    <p v-if="error" role="alert" class="text-xs text-red-700 break-words">
      {{ error }}
    </p>
    <section v-if="active" class="rounded border p-3 grid gap-1" role="status">
      <p class="font-medium break-words">
        {{ getTaskDisplayTitle(active) }}
      </p>
      <p class="text-xs text-gray-600 break-words">
        {{ active.message }}
      </p>
      <p v-for="warning in warnings" :key="warning" class="text-xs text-amber-800">
        {{ warning }}
      </p>
      <a v-if="detailUrl" :href="detailUrl" target="_blank" rel="noreferrer" class="text-xs text-brand underline">打开这条收藏</a>
    </section>
    <details v-if="tasks.length">
      <summary class="text-xs cursor-pointer text-gray-600">
        最近收藏（{{ tasks.length }}）
      </summary>
      <ul class="mt-1 max-h-32 overflow-auto">
        <li v-for="task in tasks" :key="task.taskId">
          <button type="button" class="py-1 text-xs text-left hover:underline" @click="warnings = []; show(task, true)">
            {{ getTaskDisplayTitle(task) }}
          </button>
        </li>
      </ul>
    </details>
  </main>
</template>
