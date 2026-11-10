import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import LibrarySelect from '../LibrarySelect.vue'

const mounted: ReturnType<typeof mount>[] = []
function render(props: Record<string, unknown> = {}, host: HTMLElement = document.body) {
  const wrapper = mount(LibrarySelect, { attachTo: host, props: { modelValue: 'a', ariaLabel: '测试选项', options: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta', disabled: true }, { value: 'c', label: 'Charlie' }], ...props } })
  mounted.push(wrapper)
  return wrapper
}
afterEach(() => {
  mounted.splice(0).forEach(w => w.unmount())
  document.body.innerHTML = ''
})

describe('unified choice interaction', () => {
  it('uses arrow navigation, skips disabled options, and commits only on Enter', async () => {
    const wrapper = render()
    const trigger = wrapper.get('[role=combobox]')
    await trigger.trigger('keydown', { key: 'ArrowDown' })
    expect(document.querySelector('[role=listbox]')).not.toBeNull()
    await trigger.trigger('keydown', { key: 'ArrowDown' })
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    await trigger.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:modelValue')).toEqual([['c']])
    expect(document.querySelector('[role=listbox]')).toBeNull()
  })
  it('supports empty values, Home/End and Escape without changing selection', async () => {
    const wrapper = render({ modelValue: '', options: [{ value: '', label: '未分类' }, { value: 'one', label: '收藏夹' }] })
    const trigger = wrapper.get('[role=combobox]')
    await trigger.trigger('click')
    await trigger.trigger('keydown', { key: 'End' })
    await trigger.trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    await trigger.trigger('click')
    await trigger.trigger('keydown', { key: 'Home' })
    await trigger.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:modelValue')).toEqual([['']])
  })
  it('keeps manual input valid when no discovered model matches', async () => {
    const wrapper = render({ editable: true })
    const input = wrapper.get('input')
    await input.setValue('private-model')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['private-model'])
    expect(document.body.textContent).toContain('可继续手动输入')
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:modelValue')).toHaveLength(1)
    await input.trigger('keydown', { key: 'Tab' })
    expect(document.querySelector('[role=listbox]')).toBeNull()
  })
  it('closes on outside click and when a containing fieldset is disabled', async () => {
    const fieldset = document.createElement('fieldset')
    document.body.appendChild(fieldset)
    const wrapper = render({}, fieldset)
    const trigger = wrapper.get('[role=combobox]')
    await trigger.trigger('click')
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await flushPromises()
    expect(document.querySelector('[role=listbox]')).toBeNull()
    await trigger.trigger('click')
    fieldset.disabled = true
    await flushPromises()
    expect(document.querySelector('[role=listbox]')).toBeNull()
    await wrapper.setProps({ disabled: true })
    await trigger.trigger('click')
    expect(document.querySelector('[role=listbox]')).toBeNull()
  })
})
