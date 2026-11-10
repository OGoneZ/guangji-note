import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import LibrarySelect from '@/components/library/LibrarySelect'
import ReadError from '@/components/library/ReadError'
import {
  addProviderModel,
  createProvider,
  downloadTranscriberModel,
  getAiSettings,
  saveTranscriberSettings,
  getTranscriberModels,
  patchAiSettings,
  updateProvider,
} from '@/services/settings'


const PROVIDER_TYPES = [
  { value: 'openai', label: 'OpenAI 兼容' },
  { value: 'qwen', label: 'Qwen' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'gemini', label: 'Gemini' },
]

const NOTE_STYLES = [
  { value: '', label: '默认风格' },
  { value: '结构化笔记', label: '结构化笔记' },
  { value: '简明摘要', label: '简明摘要' },
  { value: '学习卡片', label: '学习卡片' },
]

export default function AiSection() {
  const queryClient = useQueryClient()
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState({ name: '', type: 'openai', baseUrl: '', apiKey: '', model: '' })

  const aiQuery = useQuery({ queryKey: ['settings', 'ai'], queryFn: getAiSettings })
  const ai = aiQuery.data
  const [managing, setManaging] = useState('')
  const [modelDraft, setModelDraft] = useState('')
  const [keyDraft, setKeyDraft] = useState('')

  const modelsQuery = useQuery({
    queryKey: ['settings', 'transcriber-models'],
    queryFn: getTranscriberModels,
    enabled: Boolean(ai),
    refetchInterval: query => [...(query.state.data?.models ?? []), ...(query.state.data?.mlx_whisper ?? [])].some(model => model.downloading) ? 1500 : false,
  })
  const localTranscriber = ['fast-whisper', 'mlx-whisper'].includes(ai?.transcriber.type ?? '')
  const modelRows = ai?.transcriber.type === 'mlx-whisper' ? modelsQuery.data?.mlx_whisper ?? [] : modelsQuery.data?.models ?? []

  const saveProvider = useMutation({
    mutationFn: (providerId: string) =>
      updateProvider(providerId, {
        api_key: keyDraft.trim() || undefined,
      }),
    onSuccess: async () => {
      toast.success('提供商已更新')
      setManaging('')
      setKeyDraft('')
      invalidate()
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '更新失败'),
  })

  const addModelMutation = useMutation({
    mutationFn: (providerId: string) => addProviderModel(providerId, modelDraft.trim()),
    onSuccess: async () => {
      toast.success('模型已添加')
      setModelDraft('')
      invalidate()
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '添加失败'),
  })

  const downloadModel = useMutation({
    mutationFn: ({ size, engine }: { size: string; engine: string }) => downloadTranscriberModel(size, engine),
    onSuccess: (_data, { size, engine }) => {
      queryClient.setQueryData<Awaited<ReturnType<typeof getTranscriberModels>>>(['settings', 'transcriber-models'], current => current && ({
        ...current,
        [engine === 'mlx-whisper' ? 'mlx_whisper' : 'models']: (engine === 'mlx-whisper' ? current.mlx_whisper ?? [] : current.models).map(model => model.model_size === size ? { ...model, downloading: true, failed: false } : model),
      }))
      toast.success('已开始下载模型')
      queryClient.invalidateQueries({ queryKey: ['settings', 'transcriber-models'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '下载失败'),
  })

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['settings', 'ai'] })
    queryClient.invalidateQueries({ queryKey: ['library', 'preferences'] })
  }

  const saveDefaults = useMutation({
    mutationFn: patchAiSettings,
    onSuccess: () => {
      toast.success('默认模型已保存')
      invalidate()
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '保存失败'),
  })

  const saveTranscriber = useMutation({
    mutationFn: (patch: { transcriber_type?: string; whisper_model_size?: string }) =>
      saveTranscriberSettings({
        transcriber_type: patch.transcriber_type ?? ai?.transcriber.type ?? 'remote-asr',
        whisper_model_size: patch.whisper_model_size ?? ai?.transcriber.whisper_model_size,
      }),
    onSuccess: () => {
      toast.success('转写配置已保存')
      queryClient.invalidateQueries({ queryKey: ['settings', 'ai'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '保存失败'),
  })

  const addProviderMutation = useMutation({
    mutationFn: createProvider,
    onSuccess: async () => {
      toast.success('提供商已保存')
      setAdding(false)
      setDraft({ name: '', type: 'openai', baseUrl: '', apiKey: '', model: '' })
      invalidate()
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '保存失败'),
  })

  const readyProviders = (ai?.providers ?? []).filter(provider => provider.configured && provider.enabled)
  const providerOptions = [
    { value: '__auto__', label: '跟随第一个可用提供商' },
    ...readyProviders.map(provider => ({ value: provider.id, label: provider.name })),
  ]
  const selectedProvider = readyProviders.find(provider => provider.id === ai?.default_provider_id)
  const modelPool = selectedProvider
    ? selectedProvider.models
    : readyProviders.flatMap(provider => provider.models)
  const modelOptions = [
    { value: '__auto__', label: '自动选择第一个模型' },
    ...[...new Set(modelPool)].map(name => ({ value: name, label: name })),
  ]

  if (!ai) return (
    <section id="ai" className="mt-5 rounded-[var(--radius-card)] border border-line bg-paper p-6">
      <h2 className="text-[15px] font-semibold">AI 与转写</h2>
      {aiQuery.isError || aiQuery.isPaused
        ? <ReadError message="暂时无法读取 AI 配置，已有配置不会因此丢失。" retry={() => void aiQuery.refetch()} pending={aiQuery.isFetching} />
        : <p role="status" className="text-muted mt-4 text-sm">正在读取 AI 配置…</p>}
    </section>
  )

  return (
    <section id="ai" className="mt-5 rounded-[var(--radius-card)] border border-line bg-paper p-6">
      <h2 className="text-[15px] font-semibold">AI 与转写</h2>
      <p className="mt-1 text-[11px] text-muted">
        都是可选能力：没配置也不影响收藏、归档与阅读。密钥只写入后端，读回来只显示是否已配置。
      </p>

      {(aiQuery.isError || aiQuery.isPaused) && <ReadError message="AI 配置更新失败，正在显示上次读取的配置。请重试后再编辑。" retry={() => void aiQuery.refetch()} pending={aiQuery.isFetching} />}
      <fieldset disabled={aiQuery.isError || aiQuery.isPaused} className="min-w-0">
          <p className="mt-3 text-[11px] text-muted">
            {ai?.ready
              ? `已就绪：${readyProviders.map(p => `${p.name}（${p.models.length} 个模型）`).join('、')}`
              : '还没有可用的提供商与模型，笔记会保持关闭，直到配置完成。'}
          </p>

          <div className="mt-4 divide-y divide-line">
            <div className="flex items-center justify-between gap-4 py-3">
              <span className="text-[12px] text-ink">默认模型提供商</span>
              <div className="w-[196px]">
                <LibrarySelect
                  ariaLabel="默认模型提供商"
                  value={ai?.default_provider_id || '__auto__'}
                  onChange={value =>
                    saveDefaults.mutate({ default_provider_id: value === '__auto__' ? '' : value, default_model_name: '' })
                  }
                  options={providerOptions}
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 py-3">
              <span>
                <span className="block text-[12px] text-ink">默认模型</span>
                <span className="block text-[11px] text-muted">生成笔记时使用</span>
              </span>
              <div className="w-[196px]">
                <LibrarySelect
                  ariaLabel="默认模型"
                  value={ai?.default_model_name || '__auto__'}
                  onChange={value =>
                    saveDefaults.mutate({ default_model_name: value === '__auto__' ? '' : value })
                  }
                  options={modelOptions}
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 py-3">
              <span className="text-[12px] text-ink">默认笔记风格</span>
              <div className="w-[196px]">
                <LibrarySelect
                  ariaLabel="默认笔记风格"
                  value={ai?.note_style || '__default__'}
                  onChange={value =>
                    saveDefaults.mutate({ note_style: value === '__default__' ? '' : value })
                  }
                  options={NOTE_STYLES.map(entry => ({ ...entry, value: entry.value || '__default__' }))}
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 py-3">
              <span>
                <span className="block text-[12px] text-ink">转写引擎</span>
                <span className="block text-[11px] text-muted">平台字幕优先，没有字幕时才用它</span>
              </span>
              <div className="w-[196px]">
                <LibrarySelect
                  ariaLabel="转写引擎"
                  value={ai?.transcriber.type ?? ''}
                  onChange={value => saveTranscriber.mutate({ transcriber_type: value })}
                  options={(ai?.transcriber.available_types ?? []).map(entry => ({
                    value: entry.value,
                    label: entry.label,
                  }))}
                />
              </div>
            </div>

            {localTranscriber && <div className="flex items-center justify-between gap-4 py-3">
              <span className="text-[12px] text-ink">Whisper 模型规格</span>
              <div className="w-[196px]">
                <LibrarySelect
                  ariaLabel="Whisper 模型规格"
                  value={ai?.transcriber.whisper_model_size ?? 'tiny'}
                  onChange={value => saveTranscriber.mutate({ whisper_model_size: value })}
                  options={['tiny', 'base', 'small', 'medium', 'large-v3'].map(size => ({
                    value: size,
                    label: size,
                  }))}
                />
              </div>
            </div>}
          </div>

      <div className="mt-4 border-t border-line pt-3">
        <p className="mb-2 text-[12px] font-medium text-ink">管理已有提供商</p>
        <ul className="flex flex-col divide-y divide-line">
          {(ai?.providers ?? []).map(provider => (
            <li key={provider.id} className="py-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[12px] text-ink">{provider.name}</span>
                <span className={`text-[10px] ${provider.configured ? 'text-accent' : 'text-muted'}`}>
                  {provider.configured ? '已配置密钥' : '未配置密钥'}
                </span>
                <span className="text-[10px] text-muted">{provider.models.length} 个模型</span>
                <button
                  type="button"
                  onClick={() => {
                    setManaging(managing === provider.id ? '' : provider.id)
                    setKeyDraft('')
                    setModelDraft('')
                  }}
                  aria-expanded={managing === provider.id}
                  className="lib-focus lib-tap ml-auto rounded border border-line px-2 py-1 text-[11px] text-ink-soft hover:bg-accent-soft"
                >
                  {managing === provider.id ? '收起' : '编辑'}
                </button>
              </div>

              {managing === provider.id && (
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <input
                    value={keyDraft}
                    onChange={event => setKeyDraft(event.target.value)}
                    placeholder="新的 API Key（留空不变）"
                    type="password"
                    aria-label={`${provider.name} API Key`}
                    className="lib-focus rounded-[var(--radius-control)] border border-line bg-[#fafcf8] px-2.5 py-2 text-[12px]"
                  />
                  <button
                    type="button"
                    onClick={() => saveProvider.mutate(provider.id)}
                    disabled={saveProvider.isPending}
                    className="lib-focus rounded-[var(--radius-control)] border border-line px-2.5 py-2 text-[12px] text-ink-soft disabled:opacity-50"
                  >
                    保存密钥
                  </button>
                  <input
                    value={modelDraft}
                    onChange={event => setModelDraft(event.target.value)}
                    placeholder="添加模型名，例如 deepseek-chat"
                    aria-label={`${provider.name} 模型名称`}
                    className="lib-focus rounded-[var(--radius-control)] border border-line bg-[#fafcf8] px-2.5 py-2 text-[12px]"
                  />
                  <button
                    type="button"
                    onClick={() => addModelMutation.mutate(provider.id)}
                    disabled={!modelDraft.trim() || addModelMutation.isPending}
                    className="lib-focus rounded-[var(--radius-control)] border border-line px-2.5 py-2 text-[12px] text-ink-soft disabled:opacity-50"
                  >
                    添加模型
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>

      {localTranscriber && <div className="mt-4 border-t border-line pt-3">
        <p className="mb-2 text-[12px] font-medium text-ink">本地转写模型</p>
        {(modelsQuery.isError || modelsQuery.isPaused) && <ReadError message="暂时无法读取模型下载状态，请重试。" retry={() => void modelsQuery.refetch()} pending={modelsQuery.isFetching} />}
        <p className="mb-2 text-[11px] text-muted">使用本地 Whisper 时才需要下载；远程 ASR 不需要。</p>
        <ul className="flex flex-wrap gap-2">
          {modelRows.map(model => (
            <li
              key={model.model_size}
              className="flex items-center gap-2 rounded border border-line px-2 py-1 text-[11px]"
            >
              <span className="tabular-nums text-ink">{model.model_size}</span>
              <span className={model.downloaded ? 'text-accent' : 'text-muted'}>
                {model.downloaded ? '已下载' : model.downloading ? '下载中' : model.failed ? '下载失败' : '未下载'}
              </span>
              {!model.downloaded && (
                <button
                  type="button"
                  onClick={() => downloadModel.mutate({ size: model.model_size, engine: ai.transcriber.type })}
                  disabled={model.downloading || downloadModel.isPending || modelsQuery.isError || modelsQuery.isPaused}
                  className="lib-focus rounded border border-line px-1.5 py-0.5 text-[10px] hover:bg-accent-soft disabled:opacity-50"
                >
                  {model.failed ? '重试下载' : '下载'}
                </button>
              )}
            </li>
          ))}
          {modelsQuery.isPending && !modelsQuery.isPaused && <li role="status" className="text-[11px] text-muted">读取中…</li>}
        </ul>
      </div>}

      <div className="mt-4 border-t border-line pt-3">
        {adding ? (
          <form
            className="grid gap-2 sm:grid-cols-2"
            onSubmit={event => {
              event.preventDefault()
              if (!draft.name.trim() || !draft.baseUrl.trim()) {
                toast.error('请填写名称与 Base URL')
                return
              }
              addProviderMutation.mutate({
                name: draft.name.trim(),
                type: draft.type,
                base_url: draft.baseUrl.trim(),
                api_key: draft.apiKey.trim(),
                model_name: draft.model.trim(),
              })
            }}
          >
            <input
              value={draft.name}
              onChange={event => setDraft({ ...draft, name: event.target.value })}
              placeholder="提供商名称"
              aria-label="提供商名称"
              className="lib-focus rounded-[var(--radius-control)] border border-line bg-[#fafcf8] px-2.5 py-2 text-[12px]"
            />
            <LibrarySelect
              ariaLabel="提供商类型"
              value={draft.type}
              onChange={value => setDraft({ ...draft, type: value })}
              options={PROVIDER_TYPES}
            />
            <input
              value={draft.baseUrl}
              onChange={event => setDraft({ ...draft, baseUrl: event.target.value })}
              placeholder="https://api.example.com/v1"
              aria-label="Base URL"
              className="lib-focus rounded-[var(--radius-control)] border border-line bg-[#fafcf8] px-2.5 py-2 text-[12px]"
            />
            <input
              value={draft.apiKey}
              onChange={event => setDraft({ ...draft, apiKey: event.target.value })}
              placeholder="API Key（只写入，不会回显）"
              type="password"
              aria-label="API Key"
              className="lib-focus rounded-[var(--radius-control)] border border-line bg-[#fafcf8] px-2.5 py-2 text-[12px]"
            />
            <input
              value={draft.model}
              onChange={event => setDraft({ ...draft, model: event.target.value })}
              placeholder="默认模型名，例如 deepseek-chat"
              aria-label="模型名称"
              className="lib-focus rounded-[var(--radius-control)] border border-line bg-[#fafcf8] px-2.5 py-2 text-[12px] sm:col-span-2"
            />
            <div className="flex gap-2 sm:col-span-2">
              <button
                type="submit"
                disabled={addProviderMutation.isPending}
                className="lib-focus rounded-[var(--radius-control)] bg-accent px-3 py-2 text-[12px] font-medium text-white disabled:opacity-60"
              >
                保存提供商与模型
              </button>
              <button
                type="button"
                onClick={() => setAdding(false)}
                className="lib-focus rounded-[var(--radius-control)] border border-line px-3 py-2 text-[12px] text-ink-soft"
              >
                取消
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="lib-focus rounded-[var(--radius-control)] border border-line px-3 py-1.5 text-[12px] text-ink-soft hover:bg-accent-soft"
          >
            添加提供商与模型
          </button>
        )}
      </div>
      </fieldset>
    </section>
  )
}
