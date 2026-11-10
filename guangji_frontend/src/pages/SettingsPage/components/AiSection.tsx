import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import LibrarySelect from '@/components/library/LibrarySelect'
import ReadError from '@/components/library/ReadError'
import { getAiSettings, patchAiSettings, updateProvider, deleteProvider } from '@/services/settings'
import ProviderForm from './ProviderForm'

export default function AiSection() {
  const queryClient = useQueryClient()
  const query = useQuery({ queryKey: ['settings', 'ai'], queryFn: getAiSettings })
  const [editing, setEditing] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['settings', 'ai'] })
    void queryClient.invalidateQueries({ queryKey: ['library', 'preferences'] })
  }
  const action = useMutation({
    mutationFn: async ({
      kind,
      id,
      model,
    }: {
      kind: 'default' | 'enable' | 'disable' | 'delete'
      id: string
      model?: string
    }) => {
      if (kind === 'default')
        await patchAiSettings({ default_provider_id: id, default_model_name: model ?? '' })
      else if (kind === 'delete') await deleteProvider(id)
      else await updateProvider(id, { enabled: kind === 'enable' })
    },
    onSuccess: () => {
      setDeleting(null)
      invalidate()
      toast.success('模型设置已保存')
    },
    onError: (err: { msg?: string }) => toast.error(err.msg || '保存失败'),
  })
  const ai = query.data
  // Keep configured legacy entries; unused brand presets add no useful choices.
  const providers = (ai?.providers ?? []).filter(
    p => p.type !== 'built-in' || p.configured || p.models.length
  )
  const options = (ai?.providers ?? [])
    .filter(p => p.configured && p.enabled)
    .flatMap(p =>
      p.models.map(m => ({ value: JSON.stringify([p.id, m]), label: `${p.name} / ${m}` }))
    )
  const defaultValue =
    ai?.default_provider_id && ai.default_model_name
      ? JSON.stringify([ai.default_provider_id, ai.default_model_name])
      : '__auto__'
  return (
    <section id="ai" className="border-line bg-paper mt-5 rounded-[var(--radius-card)] border p-6">
      <h2 className="text-[15px] font-semibold">模型服务</h2>
      <p className="text-muted mt-1 text-xs">用于生成 AI 笔记与内容问答。收藏和阅读无需配置。</p>
      {(query.isError || query.isPaused) && (
        <ReadError
          message="暂时无法读取 AI 配置，已有配置不会因此丢失。"
          retry={() => void query.refetch()}
          pending={query.isFetching}
        />
      )}
      {!ai && query.isPending && !query.isPaused && (
        <p role="status" className="mt-4 text-sm">
          正在读取 AI 配置…
        </p>
      )}
      {ai && (
        <fieldset
          disabled={query.isError || query.isPaused || action.isPending}
          className="min-w-0"
        >
          <div className="mt-4">
            <label className="mb-2 block text-sm">默认模型</label>
            <LibrarySelect
              ariaLabel="默认模型"
              value={defaultValue}
              options={[{ value: '__auto__', label: '自动选择已启用且配置完整的模型' }, ...options]}
              onChange={value => {
                const [id, model] =
                  value === '__auto__' ? ['', ''] : (JSON.parse(value) as [string, string])
                action.mutate({ kind: 'default', id, model })
              }}
            />
          </div>
          {!providers.length && editing !== '__new__' && (
            <p className="text-muted my-4 text-sm">
              添加一个自定义服务即可开始，无需选择服务品牌。
            </p>
          )}
          <ul className="divide-line mt-4 divide-y">
            {providers.map(provider => (
              <li key={provider.id} className="py-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{provider.name}</span>
                  <span className="text-muted text-xs">
                    {!provider.enabled
                      ? '已停用'
                      : provider.configured && provider.models.length
                        ? '已配置 · 可测试调用'
                        : '配置未完成'}
                  </span>
                  <div className="ml-auto flex gap-3 text-xs">
                    <button
                      type="button"
                      onClick={() => setEditing(provider.id)}
                      className="lib-focus text-accent"
                    >
                      编辑服务
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        action.mutate({
                          kind: provider.enabled ? 'disable' : 'enable',
                          id: provider.id,
                        })
                      }
                      className="lib-focus"
                    >
                      {provider.enabled ? '停用' : '启用'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleting(provider.id)}
                      className="lib-focus text-muted"
                    >
                      删除
                    </button>
                  </div>
                </div>
                <p className="text-muted mt-1 text-xs break-all">{provider.base_url}</p>
                <p className="text-muted mt-1 text-xs break-words">
                  {provider.models.join('、') || '尚未选择模型'}
                </p>
                {deleting === provider.id && (
                  <div role="alert" className="border-line mt-3 rounded border p-3 text-sm">
                    删除服务及其模型配置？已有笔记会保留。
                    <div className="mt-2 flex gap-4">
                      <button
                        type="button"
                        className="lib-focus text-warn"
                        onClick={() => action.mutate({ kind: 'delete', id: provider.id })}
                      >
                        确认删除服务
                      </button>
                      <button type="button" className="lib-focus" onClick={() => setDeleting(null)}>
                        取消
                      </button>
                    </div>
                  </div>
                )}
                {editing === provider.id && (
                  <ProviderForm
                    key={provider.id}
                    provider={provider}
                    onSaved={() => {
                      setEditing(null)
                      invalidate()
                      toast.success('模型服务已保存')
                    }}
                    onCancel={() => setEditing(null)}
                  />
                )}
              </li>
            ))}
          </ul>
          {editing === '__new__' ? (
            <ProviderForm
              key="new"
              onSaved={() => {
                setEditing(null)
                invalidate()
                toast.success('模型服务已保存')
              }}
              onCancel={() => setEditing(null)}
            />
          ) : (
            <button
              type="button"
              onClick={() => setEditing('__new__')}
              className="lib-focus bg-accent mt-3 rounded-md px-4 py-2 text-sm text-white"
            >
              添加模型服务
            </button>
          )}
        </fieldset>
      )}
    </section>
  )
}
