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

export const getAiSettings = (): Promise<AiSettings> => request.get('/settings/ai')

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
