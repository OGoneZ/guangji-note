import type {
  DeployStatus,
  Model,
  Provider,
  ProviderCreatePayload,
  ProviderProbe,
  ProviderUpdatePayload,
  RemoteAsrConfig,
  TaskStatusResponse,
  TranscriberConfig,
  TranscriberModelsStatus,
  TranscriberType,
  WhisperModelSize,
} from './types'
import { settings } from './storage'

interface ApiEnvelope<T> {
  code: number
  msg: string
  data: T
}

function backendUrl(): string {
  return (settings.value?.backendUrl || 'http://localhost:8483').replace(/\/$/, '')
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${backendUrl()}${path}`, {
    ...init,
    headers: { ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), ...(init?.headers || {}) },
  })
  if (!res.ok) {
    const error = await res.json().catch(() => null) as { msg?: string } | null
    throw new Error(error?.msg || `请求失败（HTTP ${res.status}），请稍后重试`)
  }
  const body = (await res.json()) as ApiEnvelope<T> | T
  // 后端 ResponseWrapper 包了 {code, msg, data}；非 0 视为业务错
  if (body && typeof body === 'object' && 'code' in body) {
    const env = body as ApiEnvelope<T>
    if (env.code !== 0)
      throw new Error(env.msg || '后端返回失败')
    return env.data
  }
  return body as T
}

interface AiProvider {
  id: string
  name: string
  logo?: string
  type: string
  enabled: boolean
  configured: boolean
  base_url?: string
  models: string[]
  model_details?: Model[]
}

interface AiTranscriber {
  type: string
  whisper_model_size?: string | null
  available_types: { value: string, label: string }[]
  whisper_model_sizes?: string[]
  mlx_whisper_available?: boolean
  remote?: RemoteAsrConfig
}

export async function getProviders(): Promise<Provider[]> {
  const data = await request<{ providers: AiProvider[] }>('/api/settings/ai')
  return (data.providers ?? []).filter(provider => provider.type !== 'built-in' || provider.configured || provider.models?.length).map(provider => ({
    id: provider.id,
    name: provider.name,
    logo: provider.logo ?? provider.name,
    type: provider.type,
    enabled: provider.enabled ? 1 : 0,
    base_url: provider.base_url,
    configured: provider.configured,
    api_key: '',
  }))
}

export async function getModelsByProvider(providerId: string): Promise<Model[]> {
  return listAllModels(providerId)
}

export async function setDownloaderCookie(platform: string, cookie: string): Promise<void> {
  await request(`/api/settings/platforms/${platform}`, {
    method: 'PUT',
    body: JSON.stringify({ cookie }),
  })
}

export async function getDownloaderCookie(platform: string): Promise<boolean> {
  // Secrets are never echoed; the UI only learns whether a cookie is configured.
  const rows = await request<{ platform: string, configured: boolean }[]>('/api/settings/platforms')
  const row = rows.find(entry => entry.platform === platform)
  return Boolean(row?.configured)
}

export async function clearDownloaderCookie(platform: string): Promise<void> {
  await request(`/api/settings/platforms/${platform}`, { method: 'DELETE' })
}

// ---- Provider CRUD ----
export async function addProvider(payload: ProviderCreatePayload): Promise<string | null> {
  const created = await request<{ id: string }>('/api/settings/providers', {
    method: 'POST',
    body: JSON.stringify({
      name: payload.name,
      type: payload.type,
      base_url: payload.base_url,
      api_key: payload.api_key ?? '',
      model_name: payload.model_name ?? '',
      set_default: payload.set_default ?? false,
    }),
  })
  return created?.id ?? null
}

export async function updateProvider(payload: ProviderUpdatePayload): Promise<{ id: string, enabled: number }> {
  const updated = await request<{ id: string, configured: boolean }>(`/api/settings/providers/${payload.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      name: payload.name,
      base_url: payload.base_url,
      api_key: payload.api_key,
      enabled: payload.enabled === undefined ? undefined : Boolean(payload.enabled),
    }),
  })
  return { id: updated.id, enabled: payload.enabled ?? 1 }
}

export async function getProviderById(id: string): Promise<Provider> {
  const providers = await getProviders()
  const found = providers.find(provider => provider.id === id)
  if (!found)
    throw new Error('未找到该提供商')
  return found
}

export async function connectTest(id: string): Promise<void> {
  await request(`/api/settings/providers/${id}/test`, { method: 'POST' })
}

// ---- Model CRUD ----
export async function listAllModels(providerId: string): Promise<Model[]> {
  const data = await request<{ providers: AiProvider[] }>('/api/settings/ai')
  const provider = (data.providers ?? []).find(entry => entry.id === providerId)
  // Older backends expose names only. They remain selectable, but cannot be
  // deleted safely until the server supplies actual database IDs.
  return provider?.model_details ?? (provider?.models ?? []).map(name => ({ id: null, model_name: name, provider_id: providerId }))
}

export async function isModelConfigured(providerId: string, modelName: string): Promise<boolean> {
  if (!providerId || !modelName)
    return false
  const data = await request<{ providers: AiProvider[] }>('/api/settings/ai')
  const provider = data.providers?.find(entry => entry.id === providerId)
  return Boolean(provider?.enabled && provider.configured && provider.models.includes(modelName))
}

export async function addModel(providerId: string, modelName: string): Promise<void> {
  await request(`/api/settings/providers/${providerId}/models`, {
    method: 'POST',
    body: JSON.stringify({ model_name: modelName }),
  })
}

export async function deleteModel(modelId: number): Promise<void> {
  await request(`/api/settings/models/${modelId}`, { method: 'DELETE' })
}

// ---- Transcriber ----
export async function getTranscriberConfig(): Promise<TranscriberConfig> {
  const data = await request<{ transcriber: AiTranscriber }>('/api/settings/ai')
  const transcriber = data.transcriber
  return {
    transcriber_type: transcriber.type as TranscriberType,
    whisper_model_size: (transcriber.whisper_model_size ?? null) as WhisperModelSize | null,
    available_types: (transcriber.available_types ?? []) as TranscriberConfig['available_types'],
    whisper_model_sizes: (transcriber.whisper_model_sizes ?? []) as WhisperModelSize[],
    mlx_whisper_available: Boolean(transcriber.mlx_whisper_available),
    remote: transcriber.remote,
  }
}

export async function setTranscriberConfig(transcriberType: TranscriberType, whisperModelSize?: WhisperModelSize, remote?: RemoteAsrConfig): Promise<TranscriberConfig> {
  await request('/api/settings/transcriber', {
    method: 'PUT',
    body: JSON.stringify({
      transcriber_type: transcriberType,
      whisper_model_size: whisperModelSize ?? null,
      remote,
    }),
  })
  return getTranscriberConfig()
}

export async function getTranscriberModelsStatus(): Promise<TranscriberModelsStatus> {
  const data = await request<TranscriberModelsStatus & { models?: unknown }>('/api/settings/transcriber/models')
  return {
    whisper: data.whisper ?? [],
    mlx_whisper: data.mlx_whisper ?? [],
    mlx_available: Boolean(data.mlx_available),
  }
}

export async function downloadTranscriberModel(modelSize: WhisperModelSize, transcriberType: TranscriberType = 'fast-whisper'): Promise<void> {
  await request('/api/settings/transcriber/models/download', {
    method: 'POST',
    body: JSON.stringify({ model_size: modelSize, transcriber_type: transcriberType }),
  })
}

// ---- RAG Chat ----

// ---- Monitor ----
export async function getDeployStatus(): Promise<DeployStatus> {
  const data = await request<{ deploy: DeployStatus }>('/api/settings/status')
  return data.deploy
}

export async function getSysHealth(): Promise<{ ok: boolean, msg?: string }> {
  try {
    await request('/api/settings/status')
    return { ok: true }
  }
  catch (e) {
    return { ok: false, msg: (e as Error).message }
  }
}

export interface CollectionPreview {
  kind: string
  platform: string
  existing: {
    id: string
    title: string
    archive_status: string
    note_status: string
    trashed: boolean
  } | null
}

export function previewLibraryCollection(url: string) {
  return request<CollectionPreview>('/api/library/items/preview', {
    method: 'POST',
    body: JSON.stringify({ url }),
  })
}

export const listLibraryCollections = () => request<{ id: string, name: string }[]>('/api/library/collections')

export function collectionDetailUrl(id: string) {
  const root = (settings.value.libraryUrl?.trim() || backendUrl()).replace(/\/$/, '')
  try {
    const url = new URL(root)
    if (url.protocol !== 'https:' && url.protocol !== 'http:')
      return undefined
    return `${root}/items/${encodeURIComponent(id)}`
  }
  catch { return undefined }
}

interface LibraryJob {
  id: string
  kind: string
  status: 'queued' | 'running' | 'ready' | 'failed' | 'canceled'
  stage: string
  error_message: string
  progress?: { percent?: number }
}

export async function getTaskStatus(taskId: string): Promise<TaskStatusResponse> {
  const jobs = await request<LibraryJob[]>(
    `/api/library/jobs?current=true&item_id=${encodeURIComponent(taskId)}`,
  )
  if (!jobs.length)
    return { status: 'SUCCESS', message: '已收藏', task_id: taskId }

  const latest = new Map<string, LibraryJob>()
  for (const job of jobs) {
    if (!latest.has(job.kind))
      latest.set(job.kind, job)
  }
  const current = [...latest.values()]
  const running = current.find(job => job.status === 'running')
  const labels: Record<string, string> = { archive: '保存本地副本', transcript: '转写', note: '生成笔记' }
  if (running) {
    const percent = running.progress?.percent
    return {
      status: 'DOWNLOADING',
      message: `${labels[running.kind] ?? '正在处理'}${typeof percent === 'number' ? ` · ${Math.round(percent)}%` : ''}`,
      task_id: taskId,
    }
  }
  if (current.some(job => job.status === 'queued'))
    return { status: 'PENDING', message: '已收藏 · 等待后台处理', task_id: taskId }
  const failed = current.find(job => job.status === 'failed' || job.status === 'canceled')
  if (failed) {
    return {
      status: 'FAILED',
      message: `已收藏 · ${labels[failed.kind] ?? '处理'}${failed.status === 'canceled' ? '已取消' : '失败'}${failed.error_message ? ` · ${failed.error_message}` : ''}`,
      task_id: taskId,
    }
  }
  return { status: 'SUCCESS', message: '已收藏 · 后台处理完成', task_id: taskId }
}

export async function ping(): Promise<boolean> {
  try {
    await getProviders()
    return true
  }
  catch {
    return false
  }
}

// markdown 里的 /static/screenshots/xxx 是相对路径，extension 渲染时需要拼绝对地址
export function absolutizeMarkdownImages(md: string): string {
  const base = backendUrl()
  return md.replace(/!\[([^\]]*)\]\((\/static\/[^)]+)\)/g, (_, alt, path) => `![${alt}](${base}${path})`)
}

// backend 用 note_helper 在笔记开头插一行 '> 来源链接：URL'。侧边栏顶部已经有原片链接卡片，
// 渲染前把它剥掉，避免重复占位。复制/下载的 .md 保留原样以便溯源。
// 与 guangji_frontend/src/pages/HomePage/components/MarkdownViewer.tsx:468 对齐
export function stripSourceLink(md: string): string {
  return md.replace(/^>\s*来源链接：[^\n]*\n*/m, '')
}

// 单个图片 URL 的处理：相对路径 → 拼后端域名；B 站等带防盗链的封面 → 走后端 image_proxy
export function resolveImageUrl(url: string | undefined | null): string {
  if (!url)
    return ''
  const base = backendUrl()
  if (url.startsWith('/'))
    return `${base}${url}`
  // B 站封面、抖音封面等会做 referer 校验；走后端代理
  if (/(?:hdslb|byteimg|kpcdn|akamaized|ytimg)\.com/i.test(url))
    return `${base}/api/image_proxy?url=${encodeURIComponent(url)}`
  return url
}

// These are the same draft-only probes used by the Web settings.
export function discoverProviderModels(draft: ProviderProbe): Promise<{ models: string[] }> {
  return request('/api/settings/providers/discover', { method: 'POST', body: JSON.stringify(draft), signal: AbortSignal.timeout(25000) })
}
export function testProviderModel(draft: ProviderProbe): Promise<{ tested: boolean, model: string }> {
  return request('/api/settings/providers/test', { method: 'POST', body: JSON.stringify(draft), signal: AbortSignal.timeout(25000) })
}
export async function testRemoteAsr(config: RemoteAsrConfig, audio: File): Promise<{ text: string, timestamps_available: boolean }> {
  const data = new FormData()
  data.append('config', JSON.stringify(config))
  data.append('audio', audio)
  return request('/api/settings/transcriber/test', { method: 'POST', body: data, signal: AbortSignal.timeout(65000) })
}
export const deleteProvider = (id: string): Promise<void> => request(`/api/settings/providers/${id}`, { method: 'DELETE' })
export function setDefaultModel(providerId: string, modelName: string): Promise<void> {
  return request('/api/settings/ai', { method: 'PATCH', body: JSON.stringify({ default_provider_id: providerId, default_model_name: modelName }) })
}
