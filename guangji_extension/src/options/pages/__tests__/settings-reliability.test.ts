import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import Providers from '../Providers.vue'
import Downloader from '../Downloader.vue'
import General from '../General.vue'
import Transcriber from '../Transcriber.vue'
import LibrarySelect from '~/components/LibrarySelect.vue'
import { settings } from '~/logic/storage'

const api = vi.hoisted(() => ({
  getProviders: vi.fn(),
  getProviderById: vi.fn(),
  listAllModels: vi.fn(),
  updateProvider: vi.fn(),
  addProvider: vi.fn(),
  addModel: vi.fn(),
  deleteModel: vi.fn(),
  connectTest: vi.fn(),
  discoverProviderModels: vi.fn(),
  testProviderModel: vi.fn(),
  testRemoteAsr: vi.fn(),
  deleteProvider: vi.fn(),
  setDefaultModel: vi.fn(),
  getDownloaderCookie: vi.fn(),
  setDownloaderCookie: vi.fn(),
  clearDownloaderCookie: vi.fn(),
  getModelsByProvider: vi.fn(),
  ping: vi.fn(),
  getTranscriberConfig: vi.fn(),
  getTranscriberModelsStatus: vi.fn(),
  setTranscriberConfig: vi.fn(),
  downloadTranscriberModel: vi.fn(),
}))
vi.mock('~/logic/api', () => api)
vi.mock('~/logic/storage', () => ({ settings: ref({ providerId: 'alpha', modelName: 'old-model', backendUrl: 'http://fixture.invalid' }), settingsReady: Promise.resolve() }))
vi.mock('~/logic/cookies', () => ({ SUPPORTED_COOKIE_PLATFORMS: ['bilibili'], syncCookieToBackend: vi.fn() }))
const provider = { id: 'alpha', name: 'Alpha', enabled: 1, configured: true, type: 'custom', base_url: 'https://example.invalid/v1' }
const model = { id: 37, model_name: 'old-model', provider_id: 'alpha' }
const mounted: ReturnType<typeof mount>[] = []
function render(component: Parameters<typeof mount>[0]) {
  const wrapper = mount(component)
  mounted.push(wrapper)
  return wrapper
}
function button(wrapper: ReturnType<typeof mount>, name: string) {
  const found = wrapper.findAll('button').find(item => item.text() === name)
  if (!found)
    throw new Error(`Missing button ${name}: ${wrapper.text()}`)
  return found
}
beforeEach(() => {
  Object.values(api).forEach(mock => mock.mockReset())
  settings.value = { ...settings.value, providerId: 'alpha', modelName: 'old-model', backendUrl: 'http://fixture.invalid' }
  api.getProviders.mockResolvedValue([provider, { ...provider, id: 'beta', name: 'Beta' }])
  api.getProviderById.mockResolvedValue(provider)
  api.listAllModels.mockResolvedValue([model])
  api.getModelsByProvider.mockImplementation(async id => id === 'alpha' ? [model] : [{ ...model, id: 42, provider_id: 'beta', model_name: 'new-model' }])
  api.getDownloaderCookie.mockResolvedValue(true)
  api.getTranscriberConfig.mockResolvedValue({ transcriber_type: 'fast-whisper', whisper_model_size: 'tiny', available_types: [{ value: 'fast-whisper', label: '本地' }], whisper_model_sizes: ['tiny'], mlx_whisper_available: false })
  api.getTranscriberModelsStatus.mockResolvedValue({ whisper: [], mlx_whisper: [], mlx_available: false })
})
afterEach(() => {
  mounted.splice(0).forEach(wrapper => wrapper.unmount())
  vi.useRealTimers()
})

describe('settings failure and recovery', () => {
  it('keeps a successful deletion removed when the follow-up list read fails', async () => {
    const wrapper = render(Providers)
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text().includes('Alpha'))!.trigger('click')
    await flushPromises()
    api.listAllModels.mockRejectedValueOnce(new Error('offline after delete'))
    await button(wrapper, '删除').trigger('click')
    await button(wrapper, '确认删除模型').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('模型已删除')
    expect(wrapper.text()).toContain('模型列表更新失败')
    expect(wrapper.text()).not.toContain('删除模型失败')
    expect(wrapper.findAll('button').some(item => item.text() === '删除')).toBe(false)
    api.listAllModels.mockResolvedValue([])
    await button(wrapper, '重新读取模型列表').trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('模型列表更新失败')
    expect(api.deleteModel).toHaveBeenCalledTimes(1)
  })
  it('reports a successful addition separately from a failed list refresh', async () => {
    const wrapper = render(Providers)
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text().includes('Alpha'))!.trigger('click')
    await flushPromises()
    api.listAllModels.mockRejectedValueOnce(new Error('offline after add'))
    const name = wrapper.get('input[placeholder="例如 gpt-4o-mini"]')
    await name.setValue('new-model')
    await button(wrapper, '添加模型').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('模型已添加')
    expect(wrapper.text()).toContain('模型列表更新失败')
    expect(wrapper.text()).not.toContain('添加模型失败')
    expect((name.element as HTMLInputElement).value).toBe('')
    await button(wrapper, '重新读取模型列表').trigger('click')
    await flushPromises()
    expect(api.addModel).toHaveBeenCalledTimes(1)
  })
  it('shows a retry after first provider load failure, then edits and deletes by real ID', async () => {
    api.getProviders.mockRejectedValueOnce(new Error('offline'))
    const wrapper = render(Providers)
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('加载服务失败')
    expect(button(wrapper, '新增').attributes('disabled')).toBeDefined()
    await button(wrapper, '重试读取').trigger('click')
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text().includes('Alpha'))!.trigger('click')
    await flushPromises()
    expect(wrapper.get('input[type="password"]').attributes('placeholder')).toContain('已配置')
    await wrapper.findAll('input')[0].setValue('Renamed')
    await button(wrapper, '保存').trigger('click')
    await flushPromises()
    expect(api.updateProvider).toHaveBeenCalledWith(expect.objectContaining({ id: 'alpha', name: 'Renamed', api_key: '' }))
    await button(wrapper, '删除').trigger('click')
    expect(api.deleteModel).not.toHaveBeenCalled()
    await button(wrapper, '确认删除模型').trigger('click')
    await flushPromises()
    expect(api.deleteModel).toHaveBeenCalledWith(37)
    expect(settings.value.modelName).toBe('')
  })
  it('shows configured cookie without its value; blank cannot overwrite and clearing is explicit', async () => {
    const wrapper = render(Downloader)
    await flushPromises()
    expect(wrapper.text()).toContain('已配置')
    expect(wrapper.get('textarea').element.value).toBe('')
    expect(button(wrapper, '手动保存').attributes('disabled')).toBeDefined()
    await button(wrapper, '清除登录状态').trigger('click')
    expect(api.clearDownloaderCookie).not.toHaveBeenCalled()
    await button(wrapper, '确认清除').trigger('click')
    await flushPromises()
    expect(api.clearDownloaderCookie).toHaveBeenCalledWith('bilibili')
    expect(wrapper.text()).toContain('未配置')
  })
  it('keeps cookie read failures distinct from unconfigured and recovers in place', async () => {
    api.getDownloaderCookie.mockRejectedValueOnce(new Error('offline'))
    const wrapper = render(Downloader)
    await flushPromises()
    expect(wrapper.text()).toContain('读取失败')
    expect(wrapper.text()).not.toContain('未配置')
    expect(wrapper.get('textarea').attributes('disabled')).toBeDefined()
    await button(wrapper, '重试读取').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('已配置')
    expect(wrapper.text()).not.toContain('读取失败')
  })
  it('clears the previous model immediately when changing providers and rejects stale results', async () => {
    const wrapper = render(General)
    await flushPromises()
    expect(settings.value.modelName).toBe('old-model')
    let release: (rows: unknown[]) => void = () => {}
    api.getModelsByProvider.mockReturnValueOnce(new Promise((resolve) => {
      release = resolve
    }))
    wrapper.findAllComponents(LibrarySelect)[0].vm.$emit('update:modelValue', 'beta')
    expect(settings.value.modelName).toBe('')
    wrapper.findAllComponents(LibrarySelect)[0].vm.$emit('update:modelValue', 'alpha')
    await flushPromises()
    release([{ ...model, model_name: 'late-beta-model' }])
    await flushPromises()
    expect(wrapper.text()).not.toContain('late-beta-model')
  })
  it('shows model read errors rather than an empty model list', async () => {
    api.getModelsByProvider.mockRejectedValueOnce(new Error('offline'))
    const wrapper = render(General)
    await flushPromises()
    expect(wrapper.text()).toContain('无法读取模型')
    expect(wrapper.text()).not.toContain('该供应商还没添加可用模型')
    expect(wrapper.findAll('[role=combobox]')[1].attributes('disabled')).toBeDefined()
    await button(wrapper, '重试读取').trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('无法读取模型')
  })
  it('recovers first transcriber load failure and tracks download completion', async () => {
    vi.useFakeTimers()
    api.getTranscriberConfig.mockRejectedValueOnce(new Error('offline'))
    api.getTranscriberModelsStatus.mockResolvedValueOnce({ whisper: [{ model_size: 'tiny', downloaded: false, downloading: true }], mlx_whisper: [] })
    const wrapper = render(Transcriber)
    await flushPromises()
    expect(wrapper.text()).toContain('读取配置失败')
    await button(wrapper, '重试读取').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('下载中')
    api.getTranscriberModelsStatus.mockResolvedValue({ whisper: [{ model_size: 'tiny', downloaded: true, downloading: false }], mlx_whisper: [] })
    await vi.advanceTimersByTimeAsync(3000)
    await flushPromises()
    expect(wrapper.text()).toContain('已下载')
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('custom connection workflows', () => {
  it('discovers draft models, permits manual fallback, and tests without saving', async () => {
    const wrapper = render(Providers)
    await flushPromises()
    await button(wrapper, '新增').trigger('click')
    const inputs = wrapper.findAll('input')
    await inputs[1].setValue('draft-secret')
    await inputs[2].setValue('https://custom.example/v1')
    api.discoverProviderModels.mockRejectedValueOnce(new Error('unsupported models endpoint'))
    await button(wrapper, '获取模型列表').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('可手动输入模型后测试')
    await wrapper.get('input[placeholder="选择模型或手动输入模型 ID"]').setValue('manual-chat')
    api.testProviderModel.mockResolvedValue({ tested: true, model: 'manual-chat' })
    await button(wrapper, '测试模型').trigger('click')
    await flushPromises()
    expect(api.testProviderModel).toHaveBeenCalledWith(expect.objectContaining({ base_url: 'https://custom.example/v1', api_key: 'draft-secret', model_name: 'manual-chat' }))
    expect(api.addProvider).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('模型调用成功')
    api.addProvider.mockResolvedValue('new-service')
    await button(wrapper, '创建').trigger('click')
    await flushPromises()
    expect(api.addProvider).toHaveBeenCalledWith(expect.objectContaining({ name: 'custom.example', model_name: 'manual-chat', set_default: true }))
  })
  it('loads and saves complete remote ASR configuration without echoing the key', async () => {
    const remote = { url: 'https://asr.example/transcribe', protocol: 'openai', model: 'whisper-1', api_key_configured: true, language: 'zh', timeout: 120, timestamps: true, diarization: false, trust_env: false, chunk_seconds: 90, max_upload_bytes: 8388608 }
    const config = { transcriber_type: 'remote-asr', whisper_model_size: 'tiny', available_types: [{ value: 'remote-asr', label: 'ASR' }], whisper_model_sizes: [], remote }
    api.getTranscriberConfig.mockResolvedValue(config)
    api.setTranscriberConfig.mockResolvedValue(config)
    const wrapper = render(Transcriber)
    await flushPromises()
    expect((wrapper.get('input[type="password"]').element as HTMLInputElement).value).toBe('')
    await wrapper.get('input[type="url"]').setValue('https://changed.example/transcribe')
    await button(wrapper, '保存转写配置').trigger('click')
    await flushPromises()
    expect(api.setTranscriberConfig).toHaveBeenCalledWith('remote-asr', undefined, expect.objectContaining({ url: 'https://changed.example/transcribe', api_key: '', model: 'whisper-1', chunk_seconds: 90 }))
    expect(wrapper.text()).toContain('后续任务使用新配置')
  })
})
