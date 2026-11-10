import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import Popup from '../Popup.vue'

const boundary = vi.hoisted(() => ({ verify: vi.fn(), send: vi.fn() }))
vi.mock('~/logic/storage', () => ({
  settings: ref({ providerId: 'alpha', modelName: 'model', backendUrl: 'http://fixture.invalid', archiveOnCollect: true, noteOnCollect: true }),
  settingsReady: Promise.resolve(),
  tasks: ref([]),
  tasksReady: Promise.resolve(),
  upsertTask: vi.fn(),
}))
vi.mock('~/logic/api', () => ({
  isModelConfigured: boundary.verify,
  listLibraryCollections: async () => [],
  previewLibraryCollection: async () => ({ kind: 'article', platform: 'web', existing: null }),
  collectionDetailUrl: () => 'http://fixture.invalid/items/article',
  getTaskStatus: vi.fn(),
}))
vi.mock('webext-bridge/popup', () => ({ sendMessage: boundary.send }))
vi.mock('webextension-polyfill', () => ({ default: {
  tabs: { query: async () => [{ url: 'https://example.com/article', title: '示例文章' }] },
  runtime: { openOptionsPage: vi.fn() },
} }))

describe('popup model readiness', () => {
  it('can collect without notes after the model becomes unavailable during submission', async () => {
    boundary.verify.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('offline'))
    boundary.send.mockResolvedValue({ ok: true, created: true, warnings: [], task: {
      taskId: 'article',
      title: '示例文章',
      videoUrl: 'https://example.com/article',
      platform: 'web',
      status: 'SUCCESS',
      message: '已收藏',
    } })
    const wrapper = mount(Popup)
    try {
      await flushPromises()
      expect(wrapper.findAll<HTMLInputElement>('input[type="checkbox"]')[1].element.checked).toBe(true)
      const collect = () => wrapper.findAll('button').find(button => button.text() === '收藏当前页')!
      await collect().trigger('click')
      await flushPromises()
      expect(boundary.send).not.toHaveBeenCalled()
      expect(wrapper.text()).toContain('已取消本次笔记选项')
      expect(wrapper.findAll<HTMLInputElement>('input[type="checkbox"]')[1].element.checked).toBe(false)
      await collect().trigger('click')
      await flushPromises()
      expect(boundary.send).toHaveBeenCalledWith('guangji-start', expect.objectContaining({ archive: true, note: false }), 'background')
      expect(boundary.verify).toHaveBeenCalledTimes(2)
    }
    finally { wrapper.unmount() }
  })
})
