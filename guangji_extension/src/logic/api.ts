import type {
  DeployStatus,
  GenerateRequest,
  Model,
  Provider,
  ProviderCreatePayload,
  ProviderUpdatePayload,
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
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  })
  if (!res.ok)
    throw new Error(`HTTP ${res.status}: ${await res.text()}`)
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
}

interface AiTranscriber {
  type: string
  whisper_model_size?: string | null
  available_types: { value: string, label: string }[]
  whisper_model_sizes?: string[]
  mlx_whisper_available?: boolean
}

export async function getProviders(): Promise<Provider[]> {
  const data = await request<{ providers: AiProvider[] }>('/api/settings/ai')
  return (data.providers ?? []).map(provider => ({
    id: provider.id,
    name: provider.name,
    logo: provider.logo ?? provider.name,
    type: provider.type,
    enabled: provider.enabled ? 1 : 0,
    base_url: provider.base_url,
    // Keys are write-only now; the options page shows "已配置" instead of a value.
    api_key: provider.configured ? '' : '',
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

export async function getDownloaderCookie(platform: string): Promise<string | null> {
  // Secrets are never echoed; the UI only learns whether a cookie is configured.
  const rows = await request<{ platform: string, configured: boolean }[]>('/api/settings/platforms')
  const row = rows.find(entry => entry.platform === platform)
  return row?.configured ? '' : null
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
      model_name: '',
    }),
  })
  return created?.id ?? null
}

export async function updateProvider(payload: ProviderUpdatePayload): Promise<{ id: string, enabled: number }> {
  const updated = await request<{ id: string, configured: boolean }>(`/api/settings/providers/${payload.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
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
  if (!found) throw new Error('未找到该提供商')
  return found
}

export async function connectTest(id: string): Promise<void> {
  await request(`/api/settings/providers/${id}/test`, { method: 'POST' })
}

// ---- Model CRUD ----
export async function listAllModels(providerId: string): Promise<Model[]> {
  const data = await request<{ providers: AiProvider[] }>('/api/settings/ai')
  const provider = (data.providers ?? []).find(entry => entry.id === providerId)
  return (provider?.models ?? []).map(name => ({ id: name, model_name: name, provider_id: providerId }))
}

export async function addModel(providerId: string, modelName: string): Promise<void> {
  await request(`/api/settings/providers/${providerId}/models`, {
    method: 'POST',
    body: JSON.stringify({ model_name: modelName }),
  })
}

export async function deleteModel(modelId: number | string): Promise<void> {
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
  }
}

export async function setTranscriberConfig(transcriberType: TranscriberType, whisperModelSize?: WhisperModelSize): Promise<TranscriberConfig> {
  await request('/api/settings/transcriber', {
    method: 'PUT',
    body: JSON.stringify({
      transcriber_type: transcriberType,
      whisper_model_size: whisperModelSize ?? null,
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

/**
 * 收藏到广记收藏库（新 API）。
 *
 * 旧接口 /api/generate_note 与 /api/task_status 已随工作区一起下线，扩展现在
 * 只负责「收藏 + 可选归档/笔记」，进度通过任务列表查询。
 */
export async function generateNote(
  payload: GenerateRequest & { note?: boolean },
): Promise<{ task_id: string }> {
  const body = {
    url: payload.video_url,
    title: '',
    collection_ids: [],
    tags: [],
    archive: true,
    // 只有用户在设置里选好模型时才顺带排队笔记；收藏本身不依赖 AI。
    note: Boolean(payload.note),
    style: payload.style || '',
  }
  const res = await request<{ item: { id: string }, created: boolean, jobs: unknown[] }>(
    '/api/library/items',
    { method: 'POST', body: JSON.stringify(body) },
  )
  return { task_id: res.item.id }
}

interface LibraryJob {
  id: string
  kind: string
  status: 'queued' | 'running' | 'ready' | 'failed' | 'canceled'
  stage: string
  error_message: string
}

export async function getTaskStatus(taskId: string): Promise<TaskStatusResponse> {
  const jobs = await request<LibraryJob[]>(
    `/api/library/jobs?item_id=${encodeURIComponent(taskId)}`,
  )
  if (!jobs.length)
    return { status: 'SUCCESS', message: '已收藏', task_id: taskId }

  const failed = jobs.find(job => job.status === 'failed')
  if (failed)
    return { status: 'FAILED', message: failed.error_message || `${failed.kind} 失败`, task_id: taskId }

  if (jobs.some(job => job.status === 'running'))
    return { status: 'DOWNLOADING', message: '正在处理', task_id: taskId }
  if (jobs.some(job => job.status === 'queued'))
    return { status: 'PENDING', message: '等待处理', task_id: taskId }

  return { status: 'SUCCESS', message: '已归档', task_id: taskId }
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
  if (/(hdslb|byteimg|kpcdn|akamaized|ytimg)\.com/i.test(url))
    return `${base}/api/image_proxy?url=${encodeURIComponent(url)}`
  return url
}
