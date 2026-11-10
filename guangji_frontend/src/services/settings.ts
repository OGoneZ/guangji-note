import request from '@/utils/request'

/** Settings API: secrets are write-only; reads only report `configured`. */
export interface AiProviderInfo {
  id: string
  name: string
  type: string
  enabled: boolean
  configured: boolean
  models: string[]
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
  }
  ready: boolean
}

export const getAiSettings = (): Promise<AiSettings> => request.get('/settings/ai', { suppressToast: true })

export const patchAiSettings = (patch: {
  default_provider_id?: string
  default_model_name?: string
  note_style?: string
}): Promise<Pick<AiSettings, 'default_provider_id' | 'default_model_name' | 'note_style'>> =>
  request.patch('/settings/ai', patch)

export const createProvider = (payload: {
  name: string
  type: string
  base_url: string
  api_key: string
  model_name?: string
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
  payload: { base_url?: string; api_key?: string; enabled?: boolean }
): Promise<{ id: string; name: string; configured: boolean; models: string[] }> =>
  request.patch(`/settings/providers/${providerId}`, payload, { suppressToast: true })

export const addProviderModel = (
  providerId: string,
  modelName: string
): Promise<{ provider_id: string; models: string[] }> =>
  request.post(`/settings/providers/${providerId}/models`, { model_name: modelName }, { suppressToast: true })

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
}

export const getTranscriberModels = (): Promise<{ models: TranscriberModelRow[]; mlx_whisper?: TranscriberModelRow[] }> =>
  request.get('/settings/transcriber/models', { suppressToast: true })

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
}): Promise<{ type: string; whisper_model_size: string }> =>
  request.put('/settings/transcriber', payload, { suppressToast: true })

export interface RuntimeStatus {
  health: Record<string, unknown>
  deploy: Record<string, unknown>
}

export const getRuntimeStatus = (): Promise<RuntimeStatus> =>
  request.get('/settings/status', { suppressToast: true })
