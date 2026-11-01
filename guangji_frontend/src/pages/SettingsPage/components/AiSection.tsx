import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, Loader2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import LibrarySelect from '@/components/library/LibrarySelect'
import { addProvider, getProviderList } from '@/services/model'
import { fetchModels } from '@/services/model'
import { getTranscriberConfig, updateTranscriberConfig } from '@/services/transcriber'
import { getPreferences, updatePreferences } from '@/services/library'

interface ProviderRow {
  id: string
  name: string
  type: string
  enabled?: number
  base_url?: string
  api_key?: string
}

const PROVIDER_TYPES = [
  { value: 'openai', label: 'OpenAI 兼容' },
  { value: 'qwen', label: 'Qwen' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'gemini', label: 'Gemini' },
]

export default function AiSection() {
  const queryClient = useQueryClient()
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState({ name: '', type: 'openai', baseUrl: '', apiKey: '' })

  const providersQuery = useQuery({
    queryKey: ['providers', 'settings'],
    queryFn: () => getProviderList({ silent: true }) as unknown as Promise<ProviderRow[]>,
    retry: false,
  })
  const providers = useMemo(
    () => (providersQuery.data ?? []).filter(provider => provider.enabled !== 0),
    [providersQuery.data]
  )
  const configured = providers.filter(provider => (provider.api_key ?? '').length > 0)

  const transcriberQuery = useQuery({ queryKey: ['transcriber', 'config'], queryFn: getTranscriberConfig })
  const preferencesQuery = useQuery({ queryKey: ['library', 'preferences'], queryFn: getPreferences })
  const prefs = preferencesQuery.data

  const modelsQuery = useQuery({
    queryKey: ['providers', 'models', 'settings'],
    queryFn: async () => {
      const rows: { provider_id: string; id: string }[] = []
      for (const provider of configured) {
        const response = (await fetchModels(provider.id)) as unknown as {
          data?: { models?: { data?: { id: string }[] } }
          models?: { data?: { id: string }[] }
        }
        const list = response?.data?.models?.data ?? response?.models?.data ?? []
        for (const entry of list) rows.push({ provider_id: provider.id, id: String(entry.id) })
      }
      return rows
    },
    enabled: configured.length > 0,
    retry: false,
  })

  const saveTranscriber = useMutation({
    mutationFn: (patch: { transcriber_type?: string; whisper_model_size?: string }) =>
      updateTranscriberConfig({
        transcriber_type: patch.transcriber_type ?? transcriberQuery.data?.transcriber_type ?? 'remote-asr',
        whisper_model_size: patch.whisper_model_size ?? transcriberQuery.data?.whisper_model_size,
      }),
    onSuccess: () => {
      toast.success('转写配置已保存')
      queryClient.invalidateQueries({ queryKey: ['transcriber'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '保存失败'),
  })

  const createProvider = useMutation({
    mutationFn: () =>
      addProvider({
        name: draft.name.trim(),
        type: draft.type,
        base_url: draft.baseUrl.trim(),
        api_key: draft.apiKey.trim(),
      } as never),
    onSuccess: async () => {
      toast.success('提供商已添加')
      setAdding(false)
      setDraft({ name: '', type: 'openai', baseUrl: '', apiKey: '' })
      await queryClient.invalidateQueries({ queryKey: ['providers'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '添加失败'),
  })

  const config = transcriberQuery.data

  return (
    <section className="mt-5 rounded-[var(--radius-card)] border border-line bg-paper p-6">
      <h2 className="text-[15px] font-semibold">AI 与转写</h2>
      <p className="mt-1 text-[11px] text-muted">
        这些能力都是可选的：没配置也不影响收藏、归档与阅读。
      </p>

      {providersQuery.isPending ? (
        <p className="mt-4 inline-flex items-center gap-1.5 text-[11px] text-muted">
          <Loader2 className="h-3 w-3 animate-spin" /> 读取提供商…
        </p>
      ) : configured.length === 0 ? (
        <div className="mt-4 rounded-md bg-[#f0f4ec] px-3 py-2.5 text-[11px] leading-relaxed text-[#6f7d6a]">
          还没有带密钥的提供商。可以现在添加一个，也可以只收藏、稍后再配。
        </div>
      ) : (
        <p className="mt-3 text-[11px] text-muted">
          已配置 {configured.length} 个提供商：{configured.map(p => p.name).join('、')}
        </p>
      )}

      <div className="mt-4 divide-y divide-line">
        <div className="flex items-center justify-between gap-4 py-3">
          <span>
            <span className="block text-[12px] text-ink">默认模型提供商</span>
            <span className="block text-[11px] text-muted">生成笔记时优先使用</span>
          </span>
          <div className="w-[190px]">
            <LibrarySelect
              ariaLabel="默认模型提供商"
              value={prefs?.note_provider_id || '__auto_provider__'}
              onChange={value => {
                void updatePreferences({
                  note_provider_id: value === '__auto_provider__' ? '' : value,
                }).then(() => queryClient.invalidateQueries({ queryKey: ['library', 'preferences'] }))
              }}
              options={[
                { value: '__auto_provider__', label: '跟随第一个可用提供商' },
                ...configured.map(provider => ({ value: provider.id, label: provider.name })),
              ]}
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 py-3">
          <span>
            <span className="block text-[12px] text-ink">默认模型</span>
            <span className="block text-[11px] text-muted">
              {modelsQuery.isFetching ? '正在读取模型…' : '留空则用提供商的第一个模型'}
            </span>
          </span>
          <div className="w-[190px]">
            <LibrarySelect
              ariaLabel="默认模型"
              value={prefs?.note_model_name || '__auto_model__'}
              onChange={value => {
                void updatePreferences({
                  note_model_name: value === '__auto_model__' ? '' : value,
                }).then(() => queryClient.invalidateQueries({ queryKey: ['library', 'preferences'] }))
              }}
              options={[
                { value: '__auto_model__', label: '自动选择' },
                ...(modelsQuery.data ?? []).map(row => ({
                  value: row.id,
                  label: row.id,
                  description: row.provider_id,
                })),
              ]}
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 py-3">
          <span>
            <span className="block text-[12px] text-ink">转写引擎</span>
            <span className="block text-[11px] text-muted">平台字幕优先，没有字幕时才用它</span>
          </span>
          <div className="w-[190px]">
            <LibrarySelect
              ariaLabel="转写引擎"
              value={config?.transcriber_type ?? ''}
              onChange={value => saveTranscriber.mutate({ transcriber_type: value })}
              options={(config?.available_types ?? []).map(entry => ({
                value: entry.value,
                label: entry.label,
              }))}
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 py-3">
          <span className="text-[12px] text-ink">Whisper 模型规格</span>
          <div className="w-[190px]">
            <LibrarySelect
              ariaLabel="Whisper 模型规格"
              value={config?.whisper_model_size ?? 'tiny'}
              onChange={value => saveTranscriber.mutate({ whisper_model_size: value })}
              options={['tiny', 'base', 'small', 'medium', 'large-v3'].map(size => ({
                value: size,
                label: size,
              }))}
            />
          </div>
        </div>
      </div>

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
              createProvider.mutate()
            }}
          >
            <input
              value={draft.name}
              onChange={event => setDraft({ ...draft, name: event.target.value })}
              placeholder="名称，例如 我的 DeepSeek"
              aria-label="提供商名称"
              className="lib-focus rounded-[var(--radius-control)] border border-line bg-[#fafcf8] px-2.5 py-2 text-[12px]"
            />
            <div>
              <LibrarySelect
                ariaLabel="提供商类型"
                value={draft.type}
                onChange={value => setDraft({ ...draft, type: value })}
                options={PROVIDER_TYPES}
              />
            </div>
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
              placeholder="API Key"
              type="password"
              aria-label="API Key"
              className="lib-focus rounded-[var(--radius-control)] border border-line bg-[#fafcf8] px-2.5 py-2 text-[12px]"
            />
            <div className="flex gap-2 sm:col-span-2">
              <button
                type="submit"
                disabled={createProvider.isPending}
                className="lib-focus rounded-[var(--radius-control)] bg-accent px-3 py-2 text-[12px] font-medium text-white disabled:opacity-60"
              >
                保存提供商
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
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="lib-focus rounded-[var(--radius-control)] border border-line px-3 py-1.5 text-[12px] text-ink-soft hover:bg-accent-soft"
            >
              添加提供商
            </button>
            <Link
              to="/settings/system/model"
              className="lib-focus inline-flex items-center gap-1 text-[11px] text-accent hover:underline"
            >
              编辑或删除已有提供商
              <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
            </Link>
          </div>
        )}
      </div>
    </section>
  )
}
