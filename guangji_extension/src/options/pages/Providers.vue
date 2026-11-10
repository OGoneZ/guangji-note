<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { addModel, addProvider, connectTest, deleteModel, getProviderById, getProviders, listAllModels, updateProvider } from '~/logic/api'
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
const message = ref<{ kind: 'ok' | 'err' | 'idle', text: string }>({ kind: 'idle', text: '' })
let selection = 0
const isBuiltIn = computed(() => editing.value?.type === 'built-in')

async function refresh() {
  loading.value = true
  loadError.value = ''
  try {
    providers.value = await getProviders()
    loaded.value = true
  }
  catch (e) {
    loadError.value = `加载供应商失败：${(e as Error).message}`
  }
  finally { loading.value = false }
}

async function select(id: string) {
  if (busy.value)
    return
  const token = ++selection
  pendingRemoval.value = null
  isCreating.value = false
  selectedId.value = id
  detailLoading.value = true
  detailReady.value = false
  detailError.value = ''
  modelsError.value = ''
  message.value = { kind: 'idle', text: '' }
  try {
    const [provider, rows] = await Promise.all([getProviderById(id), listAllModels(id)])
    if (token !== selection)
      return
    editing.value = { ...provider, api_key: '' }
    models.value = rows
    newModelName.value = ''
    detailReady.value = true
  }
  catch (e) {
    if (token === selection)
      detailError.value = `读取供应商失败：${(e as Error).message}`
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
  editing.value = { name: '', api_key: '', base_url: '', type: 'custom', enabled: 1, configured: false }
  models.value = []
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
  if (!editing.value.name?.trim()) {
    message.value = { kind: 'err', text: '请输入供应商名称' }
    return
  }
  busy.value = true
  message.value = { kind: 'idle', text: '保存中…' }
  try {
    if (isCreating.value) {
      const id = await addProvider({ name: editing.value.name.trim(), api_key: editing.value.api_key || '', base_url: editing.value.base_url || '', type: 'custom' })
      await refresh()
      busy.value = false
      if (id)
        await select(id)
      message.value = { kind: 'ok', text: '已创建' }
    }
    else if (selectedId.value) {
      const payload: ProviderUpdatePayload = { id: selectedId.value, name: editing.value.name.trim(), api_key: editing.value.api_key, base_url: editing.value.base_url, enabled: editing.value.enabled }
      await updateProvider(payload)
      if (editing.value.api_key?.trim())
        editing.value.configured = true
      editing.value.api_key = ''
      await refresh()
      message.value = { kind: 'ok', text: '已保存' }
    }
  }
  catch (e) { message.value = { kind: 'err', text: `保存失败：${(e as Error).message}` } }
  finally { busy.value = false }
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
  catch (e) { message.value = { kind: 'err', text: `切换启用失败：${(e as Error).message}` } }
  finally { busy.value = false }
}

async function test() {
  if (!selectedId.value || busy.value)
    return
  busy.value = true
  message.value = { kind: 'idle', text: '测试中…' }
  try {
    await connectTest(selectedId.value)
    message.value = { kind: 'ok', text: '连接成功 ✓' }
  }
  catch (e) { message.value = { kind: 'err', text: `连接失败：${(e as Error).message}` } }
  finally { busy.value = false }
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
  catch (e) { message.value = { kind: 'err', text: `添加模型失败：${(e as Error).message}` } }
  finally { busy.value = false }
}

async function removeModel(model: Model) {
  if (model.id === null || busy.value)
    return
  busy.value = true
  try {
    await deleteModel(model.id)
    pendingRemoval.value = null
    if (settings.value.providerId === selectedId.value && settings.value.modelName === model.model_name)
      settings.value.modelName = ''
    models.value = models.value.filter(row => row.id !== model.id)
    message.value = { kind: 'ok', text: '模型已删除；使用该模型的默认选项需要重新选择。' }
    await refreshModels()
  }
  catch (e) { message.value = { kind: 'err', text: `删除模型失败：${(e as Error).message}` } }
  finally { busy.value = false }
}

onMounted(refresh)
</script>

<template>
  <div class="p-6">
    <div v-if="loadError" role="alert" class="mb-4 text-sm text-red-600">
      {{ loadError }} <button class="btn-secondary" :disabled="loading" @click="refresh">
        重试读取
      </button>
    </div>
    <p v-if="loading" role="status" class="mb-4 text-sm text-gray-500">
      读取供应商…
    </p>
    <p v-if="message.text" :role="message.kind === 'err' ? 'alert' : 'status'" class="mb-4 text-sm" :class="message.kind === 'err' ? 'text-red-600' : 'text-gray-600'">
      {{ message.text }}
    </p>
    <div class="flex gap-6">
      <aside class="w-64 shrink-0 flex flex-col gap-2">
        <div class="flex justify-between items-center">
          <h1 class="text-xl font-bold">
            模型供应商
          </h1>
          <button class="btn-secondary" :disabled="!loaded || loading || busy" @click="startCreate">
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
            <button type="button" class="flex items-center gap-2 min-w-0 flex-1 text-left" :disabled="busy" :aria-pressed="p.id === selectedId" @click="select(p.id)">
              <div class="truncate">
                {{ p.name }}
              </div>
              <span
                class="tag"
                :class="p.type === 'built-in' ? 'bg-purple-100 text-purple-700' : 'bg-gray-100 text-gray-600'"
              >{{ p.type === 'built-in' ? '内置' : '自定义' }}</span>
            </button>
            <button
              class="text-xs"
              :disabled="busy"
              :class="p.enabled === 1 ? 'text-green-600' : 'text-gray-400'"
              :title="p.enabled === 1 ? '已启用，点击禁用' : '已禁用，点击启用'"
              @click.stop="toggleEnabled(p)"
            >
              {{ p.enabled === 1 ? '✓ 启用' : '○ 禁用' }}
            </button>
          </div>
        </div>
      </aside>

      <main class="flex-1 max-w-2xl">
        <div v-if="!selectedId && !isCreating" class="text-gray-400 text-sm pt-12 text-center">
          左侧选一个供应商查看 / 编辑，或点「新增」添加新供应商
        </div>
        <p v-else-if="detailLoading" role="status" class="text-sm text-gray-500">
          读取供应商详情…
        </p>
        <div v-else-if="detailError" role="alert" class="text-sm text-red-600">
          {{ detailError }} <button class="btn-secondary" @click="select(selectedId)">
            重新读取
          </button>
        </div>
        <fieldset v-else-if="detailReady" :disabled="busy" class="flex flex-col gap-4 min-w-0">
          <h2 class="text-lg font-semibold">
            {{ isCreating ? '新增供应商' : '编辑供应商' }}
          </h2>

          <section class="section-card">
            <label class="flex items-center gap-3 text-sm">
              <span class="w-20 text-right text-gray-600">名称</span>
              <input v-model="editing.name" class="input flex-1" :disabled="isBuiltIn">
            </label>
            <label class="flex items-center gap-3 text-sm">
              <span class="w-20 text-right text-gray-600">API Key</span>
              <input v-model="editing.api_key" class="input flex-1" type="password" autocomplete="new-password" :placeholder="editing.configured ? '已配置，留空保持不变' : '尚未配置'">
            </label>
            <label class="flex items-center gap-3 text-sm">
              <span class="w-20 text-right text-gray-600">API 地址</span>
              <input v-model="editing.base_url" class="input flex-1">
            </label>
            <label v-if="!isCreating" class="flex items-center gap-3 text-sm">
              <span class="w-20 text-right text-gray-600">类型</span>
              <input :value="editing.type" class="input flex-1" disabled>
            </label>

            <div class="flex items-center gap-2 pt-2">
              <button class="btn-primary" @click="save">
                {{ isCreating ? '创建' : '保存' }}
              </button>
              <button v-if="!isCreating" class="btn-secondary" @click="test">
                测试连接
              </button>
            </div>
          </section>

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
              <input v-model="newModelName" class="input flex-1" placeholder="例如 gpt-4o-mini">
              <button class="btn-secondary" @click="addNewModel">
                添加模型
              </button>
            </div>
            <div v-if="pendingRemoval" role="group" aria-label="确认删除模型" class="rounded border p-3 text-sm">
              <p>确认删除模型 {{ pendingRemoval.model_name }}？使用它的默认选项需要重新选择。</p>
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
              <li v-for="m in models" :key="m.model_name" class="flex justify-between items-center px-2 py-1 rounded hover:bg-gray-50">
                <span class="text-sm">{{ m.model_name }}</span>
                <button class="text-xs text-red-500 hover:text-red-700" :disabled="m.id === null" :title="m.id === null ? '请升级后端以管理模型' : '删除模型'" @click="pendingRemoval = m">
                  删除
                </button>
              </li>
              <li v-if="models.length === 0" class="text-xs text-gray-400">
                该供应商下还没有模型
              </li>
            </ul>
          </section>
        </fieldset>
      </main>
    </div>
  </div>
</template>
