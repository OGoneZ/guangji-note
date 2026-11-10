import { onMessage } from 'webext-bridge/background'
import type { CollectPageInput, CollectPageResult, Settings, TaskRecord } from '~/logic/types'
import { DEFAULT_SETTINGS, MAX_TASKS, SETTINGS_KEY, TASKS_KEY } from '~/logic/constants'
import { collectionPlatform } from '~/logic/platform'
import { normalizeVideoTitle } from '~/logic/task-display'

// only on dev mode
if (import.meta.hot) {
  // @ts-expect-error for background HMR
  import('/@vite/client')
  // load latest content script
  import('./contentScriptHMR')
}

// ---------- 直接操作 chrome.storage（service worker 里别用 Vue 反应式）----------

async function readSettings(): Promise<Settings> {
  const obj = await browser.storage.local.get(SETTINGS_KEY)
  const raw = obj[SETTINGS_KEY] as string | undefined
  if (!raw)
    return { ...DEFAULT_SETTINGS }
  try {
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) }
  }
  catch {
    return { ...DEFAULT_SETTINGS }
  }
}

async function readTasks(): Promise<TaskRecord[]> {
  const obj = await browser.storage.local.get(TASKS_KEY)
  const raw = obj[TASKS_KEY] as string | undefined
  if (!raw)
    return []
  try {
    return JSON.parse(raw) as TaskRecord[]
  }
  catch {
    return []
  }
}

async function writeTasks(tasks: TaskRecord[]) {
  await browser.storage.local.set({ [TASKS_KEY]: JSON.stringify(tasks.slice(0, MAX_TASKS)) })
}

async function upsertTask(record: TaskRecord) {
  const tasks = await readTasks()
  const existing = tasks.find(task => task.taskId === record.taskId)
  await writeTasks([{ ...existing, ...record, createdAt: existing?.createdAt ?? record.createdAt }, ...tasks.filter(task => task.taskId !== record.taskId)])
}

async function collectPage(input: CollectPageInput): Promise<CollectPageResult> {
  const platform = collectionPlatform(input.url)
  if (!platform)
    return { ok: false, error: '当前页面无法收藏，请打开一个 HTTP 或 HTTPS 网页' }

  const settings = await readSettings()
  const backend = (settings.backendUrl || DEFAULT_SETTINGS.backendUrl).replace(/\/$/, '')
  const archive = input.archive ?? settings.archiveOnCollect ?? true
  const note = Boolean(settings.providerId && settings.modelName)
    && (input.note ?? settings.noteOnCollect ?? true)
  try {
    const response = await fetch(`${backend}/api/library/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: input.url,
        title: normalizeVideoTitle(input.title)?.slice(0, 500) || '',
        collection_ids: input.collectionId ? [input.collectionId] : [],
        archive,
        note,
        style: note ? settings.style : '',
        quality: archive ? settings.archiveQuality || '' : '',
        provider_id: note ? settings.providerId : undefined,
        model_name: note ? settings.modelName : undefined,
      }),
    })
    const body = await response.json().catch(() => null)
    if (!response.ok || body?.code !== 0)
      return { ok: false, error: body?.msg || `收藏请求失败（HTTP ${response.status}）` }

    const { item, created, jobs, warnings = [] } = body.data as {
      item: { id: string, title: string, platform: string }
      created: boolean
      jobs: { status: string }[]
      warnings?: string[]
    }
    const pending = jobs.some(job => job.status === 'queued' || job.status === 'running')
    const task: TaskRecord = {
      taskId: item.id,
      videoUrl: input.url,
      platform,
      status: pending ? 'PENDING' : warnings.length ? 'FAILED' : 'SUCCESS',
      message: [created ? '已收藏到广记' : '这条内容已在收藏库', pending ? '后台处理中' : '', ...warnings].filter(Boolean).join(' · '),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      title: item.title,
    }
    await upsertTask(task).catch(error => console.warn('无法保存扩展的收藏历史', error))
    return { ok: true, task, created, warnings }
  }
  catch (error) {
    return { ok: false, error: (error as Error).message }
  }
}

async function openSidePanelInTab(tabId?: number) {
  try {
    // @ts-expect-error chrome.sidePanel 类型在 webextension-polyfill 中尚未补全
    if (typeof chrome !== 'undefined' && chrome.sidePanel?.open && tabId !== undefined)
      // @ts-expect-error see above
      await chrome.sidePanel.open({ tabId })
  }
  catch (err) {
    console.warn('打开侧边栏失败：', err)
  }
}

// ---------- 消息桥 ----------

onMessage<{ [Key in keyof CollectPageInput]: CollectPageInput[Key] }, 'guangji-start'>('guangji-start', ({ data }) => collectPage(data))

// ---------- 安装时事件 ----------

browser.runtime.onInstalled.addListener(() => {
  try {
    browser.contextMenus.create({
      id: 'guangji-summarize-page',
      title: '收藏到广记',
      contexts: ['page', 'link'],
      documentUrlPatterns: ['http://*/*', 'https://*/*'],
    })
  }
  catch (e) {
    console.warn('注册右键菜单失败：', e)
  }
})

browser.contextMenus?.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== 'guangji-summarize-page')
    return
  const url = info.linkUrl || tab?.url
  if (!url)
    return
  const panel = openSidePanelInTab(tab?.id)
  const result = await collectPage({ url, title: info.linkUrl ? undefined : tab?.title })
  await panel
  if (tab?.id !== undefined) {
    await browser.action.setBadgeText({ tabId: tab.id, text: result.ok ? 'OK' : '!' })
    await browser.action.setTitle({ tabId: tab.id, title: result.ok ? result.task.message : result.error })
  }
})

// content script 占位握手 —— 未来可扩展为查询当前任务等
onMessage('get-current-tab', async () => {
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
    return { title: tab?.title, url: tab?.url }
  }
  catch {
    return { title: undefined, url: undefined }
  }
})
