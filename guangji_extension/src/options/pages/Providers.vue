<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import LibrarySelect from '~/components/LibrarySelect.vue'
import {
  addModel,
  addProvider,
  deleteModel,
  deleteProvider,
  discoverProviderModels,
  getProviderById,
  getProviders,
  listAllModels,
  setDefaultModel,
  testProviderModel,
  updateProvider,
} from '~/logic/api'
import { settings } from '~/logic/storage'
import type { Model, Provider, ProviderUpdatePayload } from '~/logic/types'

const providers = ref<Provider[]>([])
const selectedId = ref('')
const editing = ref<Partial<Provider>>({})
const models = ref<Model[]>([])
const modelsError = ref('')
const newModelName = ref('')
const pendingRemoval = ref<Model | null>(null)
const isCreating = ref(false)
const loading = ref(false)
const detailLoading = ref(false)
const loaded = ref(false)
const detailReady = ref(false)
const busy = ref(false)
const loadError = ref('')
const detailError = ref('')
const message = ref<{ kind: 'ok' | 'err' | 'idle', text: string }>({
  kind: 'idle',
  text: '',
})
let selection = 0
const discovered = ref<string[]>([])
const makeDefault = ref(true)
const confirmDeleteService = ref(false)
const canProbe = computed(() =>
  Boolean(
    editing.value.base_url?.trim()
    && (editing.value.api_key?.trim() || editing.value.configured),
  ),
)
watch(
  () => [editing.value.base_url, editing.value.api_key, newModelName.value],
  () => {
    if (!busy.value)
      message.value = { kind: 'idle', text: '' }
  },
)
function probeDraft() {
  return {
    provider_id: selectedId.value || undefined,
    base_url: editing.value.base_url || '',
    api_key: editing.value.api_key || '',
    model_name: newModelName.value.trim() || models.value[0]?.model_name || '',
  }
}
async function discover() {
  if (busy.value || !canProbe.value)
    return
  busy.value = true
  message.value = { kind: 'idle', text: '正在获取模型…' }
  try {
    discovered.value = (await discoverProviderModels(probeDraft())).models
    message.value = {
      kind: 'ok',
      text: discovered.value.length
        ? `发现 ${discovered.value.length} 个模型，请选择或手动输入。`
        : '未发现模型，请手动输入模型名称。',
    }
  }
  catch (e) {
    message.value = {
      kind: 'err',
      text: `${(e as Error).message} 可手动输入模型后测试。`,
    }
  }
  finally {
    busy.value = false
  }
}
async function useModel(model: Model) {
  if (busy.value)
    return
  busy.value = true
  try {
    await setDefaultModel(selectedId.value, model.model_name)
    settings.value.providerId = selectedId.value
    settings.value.modelName = model.model_name
    message.value = { kind: 'ok', text: '已设为网页与此扩展的默认模型' }
  }
  catch (e) {
    message.value = { kind: 'err', text: (e as Error).message }
  }
  finally {
    busy.value = false
  }
}
async function removeService() {
  if (busy.value)
    return
  busy.value = true
  try {
    await deleteProvider(selectedId.value)
    if (settings.value.providerId === selectedId.value) {
      settings.value.providerId = ''
      settings.value.modelName = ''
    }
    providers.value = providers.value.filter(p => p.id !== selectedId.value)
    selectedId.value = ''
    detailReady.value = false
    confirmDeleteService.value = false
    message.value = { kind: 'ok', text: '服务已删除，已有笔记保留' }
  }
  catch (e) {
    message.value = { kind: 'err', text: (e as Error).message }
  }
  finally {
    busy.value = false
  }
}

async function refresh() {
  loading.value = true
  loadError.value = ''
  try {
    providers.value = await getProviders()
    loaded.value = true
  }
  catch (e) {
    loadError.value = `加载服务失败：${(e as Error).message}`
  }
  finally {
    loading.value = false
  }
}

async function select(id: string) {
  if (busy.value)
    return
  const token = ++selection
  pendingRemoval.value = null
  confirmDeleteService.value = false
  discovered.value = []
  isCreating.value = false
  selectedId.value = id
  detailLoading.value = true
  detailReady.value = false
  detailError.value = ''
  modelsError.value = ''
  message.value = { kind: 'idle', text: '' }
  try {
    const [provider, rows] = await Promise.all([
      getProviderById(id),
      listAllModels(id),
    ])
    if (token !== selection)
      return
    editing.value = { ...provider, api_key: '' }
    models.value = rows
    newModelName.value = ''
    detailReady.value = true
  }
  catch (e) {
    if (token === selection)
      detailError.value = `读取服务失败：${(e as Error).message}`
  }
  finally {
    if (token === selection)
      detailLoading.value = false
  }
}

function startCreate() {
  selection++
  isCreating.value = true
  selectedId.value = ''
  detailLoading.value = false
  detailReady.value = true
  detailError.value = ''
  message.value = { kind: 'idle', text: '' }
  editing.value = {
    name: '',
    api_key: '',
    base_url: '',
    type: 'custom',
    enabled: 1,
    configured: false,
  }
  models.value = []
  newModelName.value = ''
  discovered.value = []
  modelsError.value = ''
}

async function refreshModels() {
  const id = selectedId.value
  modelsError.value = ''
  try {
    const rows = await listAllModels(id)
    if (selectedId.value === id)
      models.value = rows
  }
  catch (e) {
    if (selectedId.value === id)
      modelsError.value = `模型列表更新失败：${(e as Error).message}`
  }
}

async function save() {
  if (busy.value || !detailReady.value)
    return
  if (!editing.value.base_url?.trim()) {
    message.value = { kind: 'err', text: '请填写服务地址' }
    return
  }
  busy.value = true
  message.value = { kind: 'idle', text: '保存中…' }
  try {
    if (isCreating.value) {
      const chosen = newModelName.value.trim()
      const id = await addProvider({
        name:
          editing.value.name?.trim()
          || new URL(editing.value.base_url!).hostname,
        api_key: editing.value.api_key || '',
        base_url: editing.value.base_url || '',
        type: 'custom',
        model_name: chosen,
        set_default: Boolean(chosen && makeDefault.value),
      })
      if (id && chosen && makeDefault.value) {
        settings.value.providerId = id
        settings.value.modelName = chosen
      }
      await refresh()
      busy.value = false
      if (id)
        await select(id)
      message.value = { kind: 'ok', text: '已创建' }
    }
    else if (selectedId.value) {
      const payload: ProviderUpdatePayload = {
        id: selectedId.value,
        name:
          editing.value.name?.trim()
          || new URL(editing.value.base_url!).hostname,
        api_key: editing.value.api_key,
        base_url: editing.value.base_url,
        enabled: editing.value.enabled,
      }
      await updateProvider(payload)
      if (editing.value.api_key?.trim())
        editing.value.configured = true
      editing.value.api_key = ''
      await refresh()
      message.value = { kind: 'ok', text: '已保存' }
    }
  }
  catch (e) {
    message.value = { kind: 'err', text: `保存失败：${(e as Error).message}` }
  }
  finally {
    busy.value = false
  }
}

async function toggleEnabled(provider: Provider) {
  if (busy.value)
    return
  busy.value = true
  try {
    const enabled = provider.enabled === 1 ? 0 : 1
    await updateProvider({ id: provider.id, enabled })
    provider.enabled = enabled
    if (selectedId.value === provider.id)
      editing.value.enabled = enabled
    await refresh()
  }
  catch (e) {
    message.value = {
      kind: 'err',
      text: `切换启用失败：${(e as Error).message}`,
    }
  }
  finally {
    busy.value = false
  }
}

async function test() {
  if (busy.value || !canProbe.value || !probeDraft().model_name)
    return
  busy.value = true
  message.value = { kind: 'idle', text: '测试中…' }
  try {
    await testProviderModel(probeDraft())
    message.value = { kind: 'ok', text: '模型调用成功。草稿需保存后生效。' }
  }
  catch (e) {
    message.value = { kind: 'err', text: `连接失败：${(e as Error).message}` }
  }
  finally {
    busy.value = false
  }
}

async function addNewModel() {
  if (!selectedId.value || !newModelName.value.trim() || busy.value)
    return
  busy.value = true
  try {
    await addModel(selectedId.value, newModelName.value.trim())
    newModelName.value = ''
    message.value = { kind: 'ok', text: '模型已添加' }
    await refreshModels()
  }
  catch (e) {
    message.value = {
      kind: 'err',
      text: `添加模型失败：${(e as Error).message}`,
    }
  }
  finally {
    busy.value = false
  }
}

async function removeModel(model: Model) {
  if (model.id === null || busy.value)
    return
  busy.value = true
  try {
    await deleteModel(model.id)
    pendingRemoval.value = null
    if (
      settings.value.providerId === selectedId.value
      && settings.value.modelName === model.model_name
    ) {
      settings.value.modelName = ''
    }
    models.value = models.value.filter(row => row.id !== model.id)
    message.value = {
      kind: 'ok',
      text: '模型已删除；使用该模型的默认选项需要重新选择。',
    }
    await refreshModels()
  }
  catch (e) {
    message.value = {
      kind: 'err',
      text: `删除模型失败：${(e as Error).message}`,
    }
  }
  finally {
    busy.value = false
  }
}

onMounted(refresh)
</script>

<template>
  <div class="p-6">
    <div v-if="loadError" role="alert" class="mb-4 text-sm text-red-600">
      {{ loadError }}
      <button class="btn-secondary" :disabled="loading" @click="refresh">
        重试读取
      </button>
    </div>
    <p v-if="loading" role="status" class="mb-4 text-sm text-gray-500">
      读取服务…
    </p>
    <p
      v-if="message.text"
      :role="message.kind === 'err' ? 'alert' : 'status'"
      class="mb-4 text-sm"
      :class="message.kind === 'err' ? 'text-red-600' : 'text-gray-600'"
    >
      {{ message.text }}
    </p>
    <div class="flex flex-col lg:flex-row gap-6">
      <aside class="w-full lg:w-64 shrink-0 flex flex-col gap-2">
        <div class="flex justify-between items-center">
          <h1 class="text-xl font-bold">
            模型服务
          </h1>
          <button
            class="btn-secondary"
            :disabled="!loaded || loading || busy"
            @click="startCreate"
          >
            新增
          </button>
        </div>
        <div class="bg-white border rounded">
          <div
            v-for="p in providers"
            :key="p.id"
            class="flex items-center justify-between gap-2 px-3 py-2 border-b last:border-b-0 cursor-pointer hover:bg-gray-50"
            :class="{ 'bg-brand-soft': p.id === selectedId }"
          >
            <button
              type="button"
              class="flex items-center gap-2 min-w-0 flex-1 text-left"
              :disabled="busy"
              :aria-pressed="p.id === selectedId"
              @click="select(p.id)"
            >
              <div class="truncate">
                {{ p.name }}
              </div>
              <span class="tag text-gray-600">{{
                p.configured ? "已配置" : "配置未完成"
              }}</span>
            </button>
            <button
              class="text-xs"
              :disabled="busy"
              :class="p.enabled === 1 ? 'text-green-600' : 'text-gray-400'"
              :title="p.enabled === 1 ? '已启用，点击禁用' : '已禁用，点击启用'"
              @click.stop="toggleEnabled(p)"
            >
              {{ p.enabled === 1 ? "已启用" : "已停用" }}
            </button>
          </div>
        </div>
      </aside>

      <main class="min-w-0 flex-1 max-w-2xl">
        <div
          v-if="!selectedId && !isCreating"
          class="text-gray-400 text-sm pt-12 text-center"
        >
          左侧选一个服务查看 / 编辑，或点「新增」添加新服务
        </div>
        <p
          v-else-if="detailLoading"
          role="status"
          class="text-sm text-gray-500"
        >
          读取服务详情…
        </p>
        <div v-else-if="detailError" role="alert" class="text-sm text-red-600">
          {{ detailError }}
          <button class="btn-secondary" @click="select(selectedId)">
            重新读取
          </button>
        </div>
        <fieldset
          v-else-if="detailReady"
          :disabled="busy"
          class="flex flex-col gap-4 min-w-0"
        >
          <h2 class="text-lg font-semibold">
            {{ isCreating ? "新增服务" : "编辑服务" }}
          </h2>

          <section class="section-card">
            <p class="text-xs text-gray-500">
              自定义服务，支持 OpenAI 兼容接口。与网页共用服务配置，名称可留空。
            </p>
            <label class="flex items-center gap-3 text-sm">
              <span class="w-20 text-right text-gray-600">名称（可选）</span>
              <input v-model="editing.name" class="input flex-1">
            </label>
            <label class="flex items-center gap-3 text-sm">
              <span class="w-20 text-right text-gray-600">API Key</span>
              <input
                v-model="editing.api_key"
                class="input flex-1"
                type="password"
                autocomplete="new-password"
                :placeholder="
                  editing.configured ? '已配置，留空保持不变' : '尚未配置'
                "
              >
            </label>
            <label class="flex items-center gap-3 text-sm">
              <span class="w-20 text-right text-gray-600">Endpoint</span>
              <input v-model="editing.base_url" class="input flex-1">
            </label>
            <p class="text-xs text-gray-500">
              填写 API 基础地址，如 https://api.example.com/v1。
            </p>
            <label v-if="isCreating" class="text-sm">模型名称<LibrarySelect v-model="newModelName" editable aria-label="模型名称" class="mt-1 min-w-0 flex-1" :options="[...new Set([...discovered, ...models.map(model => model.model_name)])].map(value => ({ value, label: value }))" :disabled="busy" placeholder="选择模型或手动输入模型 ID" /></label>
            <label v-if="isCreating" class="flex gap-2 text-sm"><input
              v-model="makeDefault"
              type="checkbox"
            >保存后用于网页与此扩展的 AI 笔记和问答</label>
            <p class="text-xs text-gray-500">
              获取列表失败不影响手动配置。测试模型会发送一条简短请求，不保存设置。
            </p>

            <div class="flex flex-wrap items-center gap-2 pt-2">
              <button
                class="btn-secondary"
                :disabled="!canProbe"
                @click="discover"
              >
                获取模型列表
              </button>
              <button class="btn-primary" @click="save">
                {{ isCreating ? "创建" : "保存" }}
              </button>
              <button
                class="btn-secondary"
                :disabled="!canProbe || !probeDraft().model_name"
                @click="test"
              >
                测试模型
              </button>
            </div>
          </section>

          <div v-if="!isCreating">
            <button class="btn-secondary" @click="confirmDeleteService = true">
              删除服务
            </button>
            <div v-if="confirmDeleteService" role="alert" class="mt-2 text-sm">
              删除服务及模型配置？已有笔记会保留。<button
                class="btn-danger ml-2"
                @click="removeService"
              >
                确认删除服务
              </button><button
                class="btn-secondary ml-2"
                @click="confirmDeleteService = false"
              >
                取消
              </button>
            </div>
          </div>
          <section v-if="!isCreating" class="section-card">
            <h3 class="font-semibold">
              模型列表
            </h3>
            <p v-if="modelsError" role="alert" class="text-sm text-red-600">
              {{ modelsError }} 已完成的操作不会撤回。
              <button class="btn-secondary" @click="refreshModels">
                重新读取模型列表
              </button>
            </p>
            <div class="flex gap-2">
              <LibrarySelect v-model="newModelName" editable aria-label="模型名称" class="mt-1 min-w-0 flex-1" :options="[...new Set([...discovered, ...models.map(model => model.model_name)])].map(value => ({ value, label: value }))" :disabled="busy" placeholder="例如 gpt-4o-mini" />
              <button class="btn-secondary" @click="addNewModel">
                添加模型
              </button>
            </div>
            <div
              v-if="pendingRemoval"
              role="group"
              aria-label="确认删除模型"
              class="rounded border p-3 text-sm"
            >
              <p>
                确认删除模型
                {{ pendingRemoval.model_name }}？使用它的默认选项需要重新选择。
              </p>
              <div class="mt-2 flex gap-2">
                <button class="btn-danger" @click="removeModel(pendingRemoval)">
                  确认删除模型
                </button>
                <button class="btn-secondary" @click="pendingRemoval = null">
                  取消
                </button>
              </div>
            </div>
            <ul class="flex flex-col gap-1">
              <li
                v-for="m in models"
                :key="m.model_name"
                class="flex justify-between items-center px-2 py-1 rounded hover:bg-gray-50"
              >
                <span class="text-sm break-all">{{ m.model_name }}</span>
                <button
                  class="btn-secondary ml-auto mr-2"
                  :disabled="editing.enabled !== 1 || !editing.configured"
                  @click="useModel(m)"
                >
                  设为默认
                </button>
                <button
                  class="text-xs text-red-500 hover:text-red-700"
                  :disabled="m.id === null"
                  :title="m.id === null ? '请升级后端以管理模型' : '删除模型'"
                  @click="pendingRemoval = m"
                >
                  删除
                </button>
              </li>
              <li v-if="models.length === 0" class="text-xs text-gray-400">
                该服务下还没有模型
              </li>
            </ul>
          </section>
        </fieldset>
      </main>
    </div>
  </div>
</template>
