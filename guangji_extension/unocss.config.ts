import { defineConfig } from 'unocss/vite'
import { presetAttributify, presetIcons, presetUno, transformerDirectives } from 'unocss'

export default defineConfig({
  theme: {
    colors: {
      brand: { DEFAULT: '#35745d', strong: '#285b47', soft: '#e8f0e9' },
      ink: '#25352e',
      canvas: '#f5f6f3',
      shell: '#eef1eb',
      line: '#e3e8e2',
    },
  },
  presets: [
    presetUno(),
    presetAttributify(),
    presetIcons(),
  ],
  transformers: [
    transformerDirectives(),
  ],
})
