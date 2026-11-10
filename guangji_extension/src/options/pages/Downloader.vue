<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { clearDownloaderCookie, getDownloaderCookie, setDownloaderCookie } from '~/logic/api'
import { SUPPORTED_COOKIE_PLATFORMS, syncCookieToBackend } from '~/logic/cookies'
import { PLATFORM_LABELS } from '~/logic/platform'

type CookiePlatform = (typeof SUPPORTED_COOKIE_PLATFORMS)[number]

interface Row {
  cookie: string
  configured: boolean | null
  readError: boolean
  confirmingClear: boolean
  busy: boolean
  status: { kind: 'ok' | 'err' | 'idle', text: string }
}

const rows = reactive<Record<string, Row>>({})
const refreshing = ref(false)

function ensureRow(p: string) {
  if (!rows[p])
    rows[p] = { cookie: '', configured: null, readError: false, confirmingClear: false, busy: false, status: { kind: 'idle', text: '' } }
  return rows[p]
}

async function refreshOne(p: CookiePlatform) {
  const r = ensureRow(p)
  try {
    r.configured = await getDownloaderCookie(p)
    if (r.readError)
      r.status = { kind: 'idle', text: '' }
    r.readError = false
  }
  catch (e) {
    r.readError = true
    r.status = { kind: 'err', text: `读取失败：${(e as Error).message}` }
  }
}

async function refreshAll() {
  refreshing.value = true
  await Promise.all(SUPPORTED_COOKIE_PLATFORMS.map(refreshOne))
  refreshing.value = false
}

async function syncFromBrowser(p: CookiePlatform) {
  const r = ensureRow(p)
  if (r.busy || r.readError || r.configured === null)
    return
  r.busy = true
  r.status = { kind: 'idle', text: '从浏览器读取并同步…' }
  const res = await syncCookieToBackend(p)
  r.status = res.ok
    ? { kind: 'ok', text: `已同步 ${res.count} 条 cookie ✓` }
    : { kind: 'err', text: res.error || '同步失败' }
  if (res.ok)
    await refreshOne(p)
  r.busy = false
}

async function saveManual(p: CookiePlatform) {
  const r = ensureRow(p)
  if (r.busy || r.readError || r.configured === null)
    return
  r.busy = true
  r.status = { kind: 'idle', text: '保存中…' }
  try {
    await setDownloaderCookie(p, r.cookie.trim())
    r.cookie = ''
    r.configured = true
    r.status = { kind: 'ok', text: '已保存 ✓' }
  }
  catch (e) {
    r.status = { kind: 'err', text: `保存失败：${(e as Error).message}` }
  }
  finally {
    r.busy = false
  }
}

async function clear(p: CookiePlatform) {
  const row = ensureRow(p)
  if (row.busy || !row.configured)
    return
  row.busy = true
  try {
    await clearDownloaderCookie(p)
    row.configured = false
    row.confirmingClear = false
    row.cookie = ''
    row.status = { kind: 'ok', text: '已清除登录状态' }
  }
  catch (e) { row.status = { kind: 'err', text: `清除失败：${(e as Error).message}` } }
  finally { row.busy = false }
}

SUPPORTED_COOKIE_PLATFORMS.forEach(ensureRow)
onMounted(refreshAll)
</script>

<template>
  <div class="p-6 max-w-3xl">
    <div class="flex items-center justify-between mb-4">
      <div>
        <h1 class="text-xl font-bold">
          下载配置
        </h1>
        <p class="text-xs text-gray-500 mt-1">
          同步浏览器登录状态，让广记读取需要登录的内容。已保存的 Cookie 不会回显，留空不会修改。
        </p>
      </div>
      <button class="btn-secondary" :disabled="refreshing" @click="refreshAll">
        {{ refreshing ? '刷新中…' : '刷新' }}
      </button>
    </div>

    <section
      v-for="p in SUPPORTED_COOKIE_PLATFORMS"
      :key="p"
      class="section-card"
    >
      <div class="flex items-center justify-between">
        <h2 class="font-semibold">
          {{ PLATFORM_LABELS[p] }}
        </h2>
        <span
          v-if="rows[p]?.configured === true && !rows[p]?.readError"
          class="tag bg-green-100 text-green-700"
        >已配置</span>
        <span v-else class="tag bg-gray-100 text-gray-500">{{ rows[p]?.readError ? '读取失败' : rows[p]?.configured === null ? '读取中…' : '未配置' }}</span>
      </div>

      <textarea
        v-model="rows[p].cookie"
        class="input font-mono text-xs h-20 resize-y"
        :disabled="rows[p].busy || rows[p].readError || rows[p].configured === null"
        :aria-label="`${PLATFORM_LABELS[p]} Cookie`"
        :placeholder="rows[p].configured ? '已配置；输入新 Cookie 可替换，留空保持不变' : 'name=value; name=value; ...'"
      />

      <div v-if="rows[p].confirmingClear" role="group" :aria-label="`确认清除 ${PLATFORM_LABELS[p]} 登录状态`" class="text-sm">
        <p>清除后需要重新同步，才能读取需要登录的内容。</p>
        <button class="btn-danger" :disabled="rows[p].busy" @click="clear(p)">
          确认清除
        </button>
        <button class="btn-secondary" :disabled="rows[p].busy" @click="rows[p].confirmingClear = false">
          取消
        </button>
      </div>
      <div class="flex items-center gap-2">
        <button class="btn-primary" :disabled="rows[p].busy || rows[p].readError || rows[p].configured === null" @click="syncFromBrowser(p)">
          {{ rows[p]?.busy ? '处理中…' : '从浏览器同步' }}
        </button>
        <button class="btn-secondary" :disabled="rows[p].busy || rows[p].readError || !rows[p].cookie.trim() || rows[p].configured === null" @click="saveManual(p)">
          手动保存
        </button>
        <button v-if="rows[p].configured" class="btn-secondary" :disabled="rows[p].busy || rows[p].readError" @click="rows[p].confirmingClear = true">
          清除登录状态
        </button>
        <button v-if="rows[p].readError" class="btn-secondary" :disabled="refreshing" @click="refreshOne(p)">
          重试读取
        </button>
        <span
          v-if="rows[p]?.status?.text"
          :role="rows[p].status.kind === 'err' ? 'alert' : 'status'"
          class="text-xs"
          :class="{
            'text-green-700': rows[p].status.kind === 'ok',
            'text-red-600': rows[p].status.kind === 'err',
            'text-gray-500': rows[p].status.kind === 'idle',
          }"
        >{{ rows[p].status.text }}</span>
      </div>
    </section>
  </div>
</template>
