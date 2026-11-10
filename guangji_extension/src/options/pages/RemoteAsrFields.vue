<script setup lang="ts">
import { ref, watch } from 'vue'
import LibrarySelect from '~/components/LibrarySelect.vue'
import type { RemoteAsrConfig } from '~/logic/types'
import { testRemoteAsr } from '~/logic/api'

const props = defineProps<{ modelValue: RemoteAsrConfig }>()
const emit = defineEmits<{
  'update:modelValue': [value: RemoteAsrConfig]
  'testing': [value: boolean]
}>()
const audio = ref<File | null>(null)
const testing = ref(false)
const message = ref('')
const error = ref('')
function patch(value: Partial<RemoteAsrConfig>) {
  emit('update:modelValue', { ...props.modelValue, ...value })
}
watch(
  () => props.modelValue,
  () => {
    message.value = ''
    error.value = ''
  },
  { deep: true },
)
async function test() {
  if (!audio.value || testing.value)
    return
  testing.value = true
  emit('testing', true)
  message.value = ''
  error.value = ''
  try {
    const result = await testRemoteAsr(props.modelValue, audio.value)
    message.value = `连接与转写成功${result.timestamps_available ? '，支持时间戳' : '，本次未返回时间戳'}：${result.text}`
  }
  catch (e) {
    error.value = (e as Error).message
  }
  finally {
    testing.value = false
    emit('testing', false)
  }
}
</script>

<template>
  <section class="section-card">
    <h2 class="font-semibold">
      自定义语音服务
    </h2>
    <p class="text-xs text-gray-500">
      与网页共用配置。先测试连接与转写，再保存；无需修改环境变量。
    </p>
    <label class="text-sm">接口协议<LibrarySelect :model-value="modelValue.protocol" aria-label="接口协议" class="mt-1" :options="[{ value: 'custom', label: '自部署 ASR 接口', description: '使用现有自部署服务的转写协议' }, { value: 'openai', label: 'OpenAI 兼容转写接口', description: '使用标准兼容接口，需要指定模型' }]" :disabled="testing" @update:model-value="patch({ protocol: $event as RemoteAsrConfig['protocol'], diarization: false })" /></label>
    <label class="text-sm">转写地址（Endpoint）<input
      :value="modelValue.url"
      type="url"
      class="input w-full mt-1"
      placeholder="https://asr.example.com/v1/audio/transcriptions"
      @input="patch({ url: ($event.target as HTMLInputElement).value })"
    ></label>
    <p class="text-xs text-gray-500">
      填写完整转写接口地址。自部署协议发送 file、timestamps；兼容协议发送
      model、response_format。
    </p>
    <label class="text-sm">API Key（可选）<input
      :value="modelValue.api_key"
      type="password"
      autocomplete="new-password"
      class="input w-full mt-1"
      :placeholder="
        modelValue.api_key_configured
          ? '已保存密钥；留空保持不变'
          : '无需认证时可留空'
      "
      @input="
        patch({
          api_key: ($event.target as HTMLInputElement).value,
          clear_api_key: false,
        })
      "
    ></label>
    <label v-if="modelValue.api_key_configured" class="text-xs flex gap-2"><input
      type="checkbox"
      :checked="modelValue.clear_api_key"
      @change="
        patch({
          clear_api_key: ($event.target as HTMLInputElement).checked,
          api_key: '',
        })
      "
    >清除已保存的密钥</label>
    <label class="text-sm">模型名称{{ modelValue.protocol === "custom" ? "（可选）" : ""
    }}<input
      :value="modelValue.model"
      class="input w-full mt-1"
      placeholder="服务提供的模型 ID"
      @input="patch({ model: ($event.target as HTMLInputElement).value })"
    ></label>
    <details>
      <summary class="cursor-pointer text-sm">
        高级转写配置
      </summary>
      <div class="mt-3 grid gap-3 sm:grid-cols-2">
        <label class="text-sm">识别语言<input
          :value="modelValue.language"
          class="input w-full mt-1"
          placeholder="留空自动识别，例如 zh"
          @input="
            patch({ language: ($event.target as HTMLInputElement).value })
          "
        ></label>
        <label class="text-sm">请求超时（秒）<input
          :value="modelValue.timeout"
          type="number"
          min="5"
          max="7200"
          class="input w-full mt-1"
          @input="
            patch({
              timeout: Number(($event.target as HTMLInputElement).value),
            })
          "
        ></label>
        <label class="text-sm">每段音频时长（秒）<input
          :value="modelValue.chunk_seconds"
          type="number"
          min="30"
          max="600"
          class="input w-full mt-1"
          @input="
            patch({
              chunk_seconds: Number(
                ($event.target as HTMLInputElement).value,
              ),
            })
          "
        ></label>
        <label class="text-sm">单次上传上限（MB）<input
          :value="modelValue.max_upload_bytes / 1048576"
          type="number"
          min="0.125"
          max="100"
          step="0.125"
          class="input w-full mt-1"
          @input="
            patch({
              max_upload_bytes: Math.round(
                Number(($event.target as HTMLInputElement).value) * 1048576,
              ),
            })
          "
        ></label>
        <label class="text-sm flex gap-2"><input
          type="checkbox"
          :checked="modelValue.timestamps"
          @change="
            patch({ timestamps: ($event.target as HTMLInputElement).checked })
          "
        >请求句子时间戳</label>
        <label class="text-sm flex gap-2"><input
          type="checkbox"
          :checked="modelValue.trust_env"
          @change="
            patch({ trust_env: ($event.target as HTMLInputElement).checked })
          "
        >使用后端网络代理</label>
        <label
          v-if="modelValue.protocol === 'custom'"
          class="text-sm flex gap-2 sm:col-span-2"
        ><input
          type="checkbox"
          :checked="modelValue.diarization"
          @change="
            patch({
              diarization: ($event.target as HTMLInputElement).checked,
            })
          "
        >区分说话人（服务需支持 /v1/audio/diarizations）</label>
      </div>
    </details>
    <label class="text-sm">测试音频<input
      type="file"
      accept="audio/*"
      class="block mt-1 max-w-full text-xs"
      @change="
        audio = ($event.target as HTMLInputElement).files?.[0] ?? null
      "
    ></label>
    <p class="text-xs text-gray-500">
      含语音的短音频，不超过 5 MB。测试不保存配置、不加入收藏库。
    </p>
    <button
      class="btn-secondary self-start"
      :disabled="
        testing
          || !audio
          || audio.size > 5 * 1024 * 1024
          || !modelValue.url
          || (modelValue.protocol === 'openai' && !modelValue.model.trim())
      "
      @click="test"
    >
      {{ testing ? "正在测试转写…" : "测试连接与转写" }}
    </button>
    <p v-if="message" role="status" class="text-sm text-green-700 break-words">
      {{ message }}
    </p>
    <p v-if="error" role="alert" class="text-sm text-red-600">
      {{ error }}
    </p>
  </section>
</template>
