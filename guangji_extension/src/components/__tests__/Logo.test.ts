import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import Logo from '../Logo.vue'

describe('logo component', () => {
  it('renders the Guangji mark without a template navigation link', () => {
    const wrapper = mount(Logo)

    expect(wrapper.text()).toBe('广记')
    expect(wrapper.find('svg').exists()).toBe(true)
    expect(wrapper.find('a').exists()).toBe(false)
  })
})
