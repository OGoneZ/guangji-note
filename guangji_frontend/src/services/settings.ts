import request from '@/utils/request'

/** Settings API: secrets are write-only; reads only report `configured`. */
export interface AiProviderInfo {
  id: string
  name: string
  type: string
  enabled: boolean
  configured: boolean
  models: string[]
  base_url: string
  model_details?: { id: number; model_name: string; provider_id: string }[]
}

export interface AiSettings {
  providers: AiProviderInfo[]
  default_provider_id: string
  default_model_name: string
  note_style: string
  transcriber: {
    type: string
    whisper_model_size: string
    available_types: { value: string; label: string }[]
    whisper_model_sizes?: string[]
    remote?: RemoteAsrConfig
  }
  ready: boolean
}

export const getAiSettings = (): Promise<AiSettings> =>
  request.get('/settings/ai', { suppressToast: true })

export const patchAiSettings = (patch: {
  default_provider_id?: string
  default_model_name?: string
  note_style?: string
}): Promise<Pick<AiSettings, 'default_provider_id' | 'default_model_name' | 'note_style'>> =>
  request.patch('/settings/ai', patch)

export const createProvider = (payload: {
  name?: string
  type?: string
  base_url: string
  api_key: string
  model_name?: string
  model_names?: string[]
  set_default?: boolean
}): Promise<{ id: string; name: string; configured: boolean; models: string[] }> =>
  request.post('/settings/providers', payload, { suppressToast: true })

export interface PlatformStatus {
  platform: string
  configured: boolean
}

export const getPlatforms = (): Promise<PlatformStatus[]> => request.get('/settings/platforms')

export const setPlatformCookie = (platform: string, cookie: string): Promise<PlatformStatus> =>
  request.put(`/settings/platforms/${platform}`, { cookie }, { suppressToast: true })

export const clearPlatformCookie = (platform: string): Promise<PlatformStatus> =>
  request.delete(`/settings/platforms/${platform}`, { suppressToast: true })

export const updateProvider = (
  providerId: string,
  payload: {
    name?: string
    base_url?: string
    api_key?: string
    enabled?: boolean
    model_names?: string[]
    model_name?: string
    set_default?: boolean
  }
): Promise<{ id: string; name: string; configured: boolean; models: string[] }> =>
  request.patch(`/settings/providers/${providerId}`, payload, { suppressToast: true })

export const addProviderModel = (
  providerId: string,
  modelName: string
): Promise<{ provider_id: string; models: string[] }> =>
  request.post(
    `/settings/providers/${providerId}/models`,
    { model_name: modelName },
    { suppressToast: true }
  )

export interface ProxySettings {
  enabled: boolean
  url: string
  effective: string
}

export const getProxy = (): Promise<ProxySettings> => request.get('/settings/proxy')

export const saveProxy = (payload: { enabled: boolean; url: string }): Promise<ProxySettings> =>
  request.put('/settings/proxy', payload, { suppressToast: true })

export interface TranscriberModelRow {
  model_size: string
  downloaded: boolean
  downloading: boolean
  failed: boolean
  error?: string
}

export const getTranscriberModels = (): Promise<{
  models: TranscriberModelRow[]
  mlx_whisper?: TranscriberModelRow[]
}> => request.get('/settings/transcriber/models', { suppressToast: true })

export const downloadTranscriberModel = (
  modelSize: string,
  transcriberType: string
): Promise<unknown> =>
  request.post(
    '/settings/transcriber/models/download',
    { model_size: modelSize, transcriber_type: transcriberType },
    { suppressToast: true }
  )

export const saveTranscriberSettings = (payload: {
  transcriber_type: string
  whisper_model_size?: string
  remote?: RemoteAsrConfig
}): Promise<{ type: string; whisper_model_size: string }> =>
  request.put('/settings/transcriber', payload, { suppressToast: true })

export interface RuntimeStatus {
  health: Record<string, unknown>
  deploy: Record<string, unknown>
}

export const getRuntimeStatus = (): Promise<RuntimeStatus> =>
  request.get('/settings/status', { suppressToast: true })

export interface RemoteAsrConfig {
  url: string
  api_key?: string
  api_key_configured?: boolean
  clear_api_key?: boolean
  protocol: 'custom' | 'openai'
  model: string
  language: string
  timeout: number
  timestamps: boolean
  diarization: boolean
  trust_env: boolean
  chunk_seconds: number
  max_upload_bytes: number
}

export const remoteAsrDefaults: RemoteAsrConfig = {
  url: '',
  api_key: '',
  protocol: 'custom',
  model: '',
  language: '',
  timeout: 1800,
  timestamps: false,
  diarization: false,
  trust_env: true,
  chunk_seconds: 60,
  max_upload_bytes: 8388608,
}

export interface ProviderProbe {
  provider_id?: string
  base_url: string
  api_key: string
  model_name?: string
}
export const discoverProviderModels = (draft: ProviderProbe): Promise<{ models: string[] }> =>
  request.post('/settings/providers/discover', draft, { suppressToast: true, timeout: 25000 })
export const testProviderModel = (
  draft: ProviderProbe
): Promise<{ tested: boolean; model: string }> =>
  request.post('/settings/providers/test', draft, { suppressToast: true, timeout: 25000 })
export const deleteProvider = (id: string): Promise<unknown> =>
  request.delete(`/settings/providers/${id}`, { suppressToast: true })
export const testRemoteAsr = (
  config: RemoteAsrConfig,
  audio: File
): Promise<{ text: string; timestamps_available: boolean }> => {
  const data = new FormData()
  data.append('config', JSON.stringify(config))
  data.append('audio', audio)
  return request.post('/settings/transcriber/test', data, { suppressToast: true, timeout: 65000 })
}
