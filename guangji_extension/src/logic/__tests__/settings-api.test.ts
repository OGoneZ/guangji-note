import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearDownloaderCookie, deleteModel, getDownloaderCookie, getProviders, isModelConfigured, listAllModels, updateProvider } from '../api'

vi.mock('../storage', () => ({ settings: { value: { backendUrl: 'http://fixture.invalid' } } }))
const fetchMock = vi.fn()
const provider = { id: 'alpha', name: 'Alpha', enabled: true, configured: true, type: 'openai', models: ['gpt-4o'], model_details: [{ id: 37, model_name: 'gpt-4o', provider_id: 'alpha' }] }
function respond(data: unknown) {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ code: 0, data }) })
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
})
describe('settings API contract', () => {
  it('preserves configured state without returning credentials', async () => {
    respond({ providers: [provider] })
    expect((await getProviders())[0]).toMatchObject({ configured: true, api_key: '' })
    respond([{ platform: 'bilibili', configured: true }])
    expect(await getDownloaderCookie('bilibili')).toBe(true)
    expect(await getDownloaderCookie('youtube')).toBe(false)
  })
  it('deletes by the actual model ID and disables legacy-name deletion', async () => {
    respond({ providers: [provider] })
    const [model] = await listAllModels('alpha')
    expect(model.id).toBe(37)
    await deleteModel(model.id!)
    expect(fetchMock.mock.lastCall).toEqual(['http://fixture.invalid/api/settings/models/37', expect.objectContaining({ method: 'DELETE' })])
    respond({ providers: [{ ...provider, model_details: undefined }] })
    expect((await listAllModels('alpha'))[0].id).toBeNull()
  })
  it('submits the edited name and leaves blank keys unchanged', async () => {
    respond({ id: 'alpha', configured: true })
    await updateProvider({ id: 'alpha', name: 'Renamed', api_key: '' })
    expect(JSON.parse(fetchMock.mock.lastCall![1].body)).toEqual({ name: 'Renamed', api_key: '' })
    await clearDownloaderCookie('bilibili')
    expect(fetchMock.mock.lastCall![1].method).toBe('DELETE')
  })
  it('validates model membership, enabled state and credentials', async () => {
    respond({ providers: [provider] })
    expect(await isModelConfigured('alpha', 'gpt-4o')).toBe(true)
    expect(await isModelConfigured('alpha', 'old-model')).toBe(false)
    expect(await isModelConfigured('another-provider', 'gpt-4o')).toBe(false)
    respond({ providers: [{ ...provider, enabled: false }] })
    expect(await isModelConfigured('alpha', 'gpt-4o')).toBe(false)
    respond({ providers: [{ ...provider, configured: false }] })
    expect(await isModelConfigured('alpha', 'gpt-4o')).toBe(false)
  })
})
