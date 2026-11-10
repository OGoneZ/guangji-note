<script lang="ts">
</script>

<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue'
import type { CSSProperties } from 'vue'
import '../styles/choice.css'

const props = withDefaults(
  defineProps<{
    modelValue?: string
    options: {
      value: string
      label: string
      description?: string
      disabled?: boolean
    }[]
    ariaLabel: string
    placeholder?: string
    disabled?: boolean
    editable?: boolean
  }>(),
  { modelValue: '', placeholder: '请选择', disabled: false, editable: false },
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

let sequence = 0

const id = `choice-${++sequence}`
const field = ref<HTMLElement | null>(null)
const control = ref<HTMLInputElement | HTMLButtonElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const open = ref(false)
const filter = ref('')
const active = ref(-1)
const position = ref<CSSProperties>({})
let typeahead = ''
let typedAt = 0
let observer: MutationObserver | undefined
const choices = computed(() =>
  props.options.filter(
    option =>
      !props.editable
      || option.label.toLowerCase().includes(filter.value.toLowerCase()),
  ),
)
const selected = computed(() =>
  props.options.find(option => option.value === props.modelValue),
)
const unavailable = () => props.disabled || control.value?.matches(':disabled') || Boolean(control.value?.closest('fieldset[disabled]'))
function place() {
  if (!open.value || !field.value)
    return
  const rect = control.value!.getBoundingClientRect()
  const width = Math.min(rect.width, innerWidth - 24)
  const below = innerHeight - rect.bottom - 12
  const above = rect.top - 12
  const upwards = below < 240 && above > below
  position.value = {
    position: 'fixed',
    width: `${width}px`,
    left: `${Math.max(12, Math.min(rect.left, innerWidth - width - 12))}px`,
    maxHeight: `${Math.max(48, Math.min(320, (upwards ? above : below) - 6))}px`,
    ...(upwards
      ? { bottom: `${innerHeight - rect.top + 6}px` }
      : { top: `${rect.bottom + 6}px` }),
  }
}
function show() {
  if (unavailable())
    return
  for (let node: Element | null = control.value; node; node = node.parentElement)
    observer?.observe(node, { attributes: true, attributeFilter: ['disabled'] })
  filter.value = ''
  active.value = props.editable
    ? -1
    : choices.value.findIndex(
      option => option.value === props.modelValue && !option.disabled,
    )
  open.value = true
  place()
}
function choose(index: number) {
  const option = choices.value[index]
  if (unavailable() || !option || option.disabled)
    return
  emit('update:modelValue', option.value)
  open.value = false
  control.value?.focus()
}
function move(direction: number) {
  const count = choices.value.length
  for (let step = 1; step <= count; step++) {
    const index
      = ((active.value < 0 && direction < 0 ? 0 : active.value)
      + direction * step
      + count * 2)
      % count
    if (!choices.value[index].disabled) {
      active.value = index
      break
    }
  }
}
function keydown(event: KeyboardEvent) {
  if (unavailable() || event.isComposing)
    return
  if (event.key === 'Escape') {
    if (open.value) {
      event.preventDefault()
      event.stopPropagation()
    }
    open.value = false
  }
  else if (event.key === 'Tab') {
    open.value = false
  }
  else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    if (!open.value)
      show()
    else move(event.key === 'ArrowDown' ? 1 : -1)
    if (active.value < 0)
      move(event.key === 'ArrowDown' ? 1 : -1)
  }
  else if (
    (event.key === 'Home' || event.key === 'End')
    && open.value
    && !props.editable
  ) {
    event.preventDefault()
    active.value = -1
    move(event.key === 'Home' ? 1 : -1)
  }
  else if (event.key === 'Enter' || (!props.editable && event.key === ' ')) {
    if (!open.value) {
      if (!props.editable) {
        event.preventDefault()
        show()
      }
    }
    else if (active.value >= 0) {
      event.preventDefault()
      choose(active.value)
    }
  }
  else if (
    !props.editable
    && event.key.length === 1
    && !event.ctrlKey
    && !event.metaKey
    && !event.altKey
  ) {
    if (!open.value)
      show()
    typeahead = Date.now() - typedAt > 700 ? event.key : typeahead + event.key
    typedAt = Date.now()
    const index = choices.value.findIndex(
      option =>
        !option.disabled
        && option.label.toLowerCase().startsWith(typeahead.toLowerCase()),
    )
    if (index >= 0)
      active.value = index
  }
}
function outside(event: PointerEvent) {
  if (
    !field.value?.contains(event.target as Node)
    && !panel.value?.contains(event.target as Node)
  ) {
    open.value = false
  }
}
watch(active, async () => {
  await nextTick()
  if (open.value) {
    document
      .getElementById(`${id}-${active.value}`)
      ?.scrollIntoView?.({ block: 'nearest' })
  }
})
watch(
  () => props.disabled,
  (value) => {
    if (value)
      open.value = false
  },
)
watch(choices, () => {
  active.value = -1
})
onMounted(() => {
  window.addEventListener('resize', place)
  window.addEventListener('scroll', place, true)
  document.addEventListener('pointerdown', outside)
  observer = new MutationObserver(() => {
    if (unavailable())
      open.value = false
  })
  for (
    let node: Element | null = control.value;
    node;
    node = node.parentElement
  )
    observer.observe(node, { attributes: true, attributeFilter: ['disabled'] })
})
onBeforeUnmount(() => {
  observer?.disconnect()
  window.removeEventListener('resize', place)
  window.removeEventListener('scroll', place, true)
  document.removeEventListener('pointerdown', outside)
})
</script>

<template>
  <div ref="field" class="choice-field">
    <input
      v-if="editable"
      ref="control"
      :value="modelValue"
      class="choice-trigger"
      role="combobox"
      :aria-label="ariaLabel"
      aria-autocomplete="list"
      :aria-expanded="open && (!editable || choices.length > 0)"
      :aria-controls="open && (!editable || choices.length > 0) ? id : undefined"
      :aria-activedescendant="
        open && active >= 0 ? `${id}-${active}` : undefined
      "
      :disabled="disabled"
      :placeholder="placeholder"
      autocomplete="off"
      @focus="show"
      @click="!open && show()"
      @blur="open = false"
      @keydown="keydown"
      @input="
        emit('update:modelValue', ($event.target as HTMLInputElement).value);
        filter = ($event.target as HTMLInputElement).value;
        active = -1;
        open = true;
      "
    >
    <button
      v-else
      ref="control"
      type="button"
      class="choice-trigger"
      role="combobox"
      aria-haspopup="listbox"
      :aria-label="ariaLabel"
      :aria-expanded="open && (!editable || choices.length > 0)"
      :aria-controls="open && (!editable || choices.length > 0) ? id : undefined"
      :aria-activedescendant="
        open && active >= 0 ? `${id}-${active}` : undefined
      "
      :disabled="disabled"
      @click="open ? (open = false) : show()"
      @blur="open = false"
      @keydown="keydown"
    >
      <span>{{ selected?.label || placeholder }}</span><svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </button>
    <button
      v-if="editable"
      type="button"
      class="choice-toggle"
      tabindex="-1"
      :disabled="disabled"
      :aria-label="`${open ? '收起' : '展开'}${ariaLabel}选项`"
      @mousedown.prevent
      @click="open ? (open = false) : (control?.focus(), show())"
    >
      <svg
        class="choice-chevron"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </button>
    <p v-if="editable && !choices.length" role="status" class="choice-hint">
      没有匹配的候选模型，可继续手动输入。
    </p>
    <Teleport to="body">
      <div
        v-if="open && (!editable || choices.length > 0)"
        :id="id"
        ref="panel"
        class="choice-panel"
        role="listbox"
        :aria-label="`${ariaLabel}选项`"
        :style="position"
      >
        <div class="choice-caption">
          {{ editable ? "可选模型 · 支持手动输入" : ariaLabel }}
        </div>
        <div
          v-for="(option, index) in choices"
          :id="`${id}-${index}`"
          :key="option.value"
          role="option"
          :aria-selected="modelValue === option.value"
          :aria-disabled="option.disabled || undefined"
          :data-active="index === active"
          class="choice-option"
          @mousedown.prevent
          @mousemove="!option.disabled && (active = index)"
          @click="choose(index)"
        >
          <span>{{ option.label
          }}<span v-if="option.description" class="choice-description">{{
            option.description
          }}</span></span><svg
            v-if="modelValue === option.value"
            class="choice-check"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <path d="m5 12 4 4L19 6" />
          </svg>
        </div>
        <div v-if="!choices.length" class="choice-empty">
          {{ editable ? "没有匹配的候选模型，可继续手动输入。" : "暂无可选项" }}
        </div>
      </div>
    </Teleport>
  </div>
</template>
