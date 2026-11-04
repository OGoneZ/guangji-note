import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Archive, FolderPlus, Link2, Sparkles, Tag } from 'lucide-react'
import toast from 'react-hot-toast'
import { Link } from 'react-router-dom'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import LibrarySelect from '@/components/library/LibrarySelect'
import { createCollection, createItem, getPreferences } from '@/services/library'
import { getAiSettings } from '@/services/settings'

import type { LibraryCollection } from '@/types/library'

interface CollectDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  collections: LibraryCollection[]
  defaultCollectionId?: string
  onCollected?: (itemId: string) => void
}


const STYLES = [
  { value: '__default__', label: '默认风格' },
  { value: '结构化笔记', label: '结构化笔记', description: '分点列出核心结论与论据' },
  { value: '简明摘要', label: '简明摘要', description: '用几段话讲清内容主线' },
  { value: '学习卡片', label: '学习卡片', description: '按知识点拆成问答形式' },
]

const QUALITIES = [
  { value: '', label: '跟随默认', description: '使用后端的归档画质上限' },
  { value: '720p', label: '720p', description: '更省空间' },
  { value: '1080p', label: '1080p', description: '清晰度与空间的平衡' },
  { value: 'original', label: '原始画质', description: '来源可获取的最高质量' },
]

export default function CollectDialog({
  open,
  onOpenChange,
  collections,
  defaultCollectionId = '',
  onCollected,
}: CollectDialogProps) {
  const queryClient = useQueryClient()
  const preferences = useQuery({ queryKey: ['library', 'preferences'], queryFn: getPreferences })
  const aiQuery = useQuery({
    queryKey: ['settings', 'ai'],
    queryFn: getAiSettings,
    enabled: open,
    retry: false,
  })

  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [tagDraft, setTagDraft] = useState('')
  const [collectionId, setCollectionId] = useState(defaultCollectionId)
  const [archive, setArchive] = useState(true)
  const [noteOverride, setNoteOverride] = useState<boolean>()
  const [style, setStyle] = useState('')
  const [quality, setQuality] = useState('')
  const [providerId, setProviderId] = useState('')
  const [modelName, setModelName] = useState('')
  const [advanced, setAdvanced] = useState(false)
  const [error, setError] = useState('')
  const pristineRef = useRef(true)

  // "AI available" means a provider WITH a key and at least one model — the
  // built-in provider list alone is not enough.
  const providers = useMemo(
    () => (aiQuery.data?.providers ?? []).filter(provider => provider.configured),
    [aiQuery.data]
  )
  const hasAi = Boolean(aiQuery.data?.ready)
  const isXiaohongshu = /https?:\/\/(?:xhslink\.(?:com|cn)|(?:www\.)?(?:xiaohongshu|rednote)\.com)\//i.test(url)
  const note = noteOverride ?? (isXiaohongshu || Boolean(preferences.data?.note_on_collect))

  const models = useMemo(() => {
    const chosen = providers.find(provider => provider.id === providerId)
    if (chosen) return chosen.models
    return [...new Set(providers.flatMap(provider => provider.models))]
  }, [providers, providerId])

  // Reset only when the dialog opens. Defaults arriving later are applied only
  // while the form is untouched, so slow requests never erase user input.
  useEffect(() => {
    if (!open) return
    pristineRef.current = true
    setUrl('')
    setTitle('')
    setTags([])
    setTagDraft('')
    setCollectionId(defaultCollectionId)
    setArchive(true)
    setNoteOverride(undefined)
    setStyle('')
    setQuality('')
    setProviderId('')
    setModelName('')
    setAdvanced(false)
    setError('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultCollectionId])

  const defaultsReady = Boolean(preferences.data) && aiQuery.isSuccess
  useEffect(() => {
    if (!open || !defaultsReady || !pristineRef.current) return
    setArchive(preferences.data?.archive_on_collect ?? true)
    setStyle(preferences.data?.note_style ?? '')
    setProviderId(preferences.data?.note_provider_id || providers[0]?.id || '')
    setModelName(preferences.data?.note_model_name || '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultsReady, hasAi, preferences.data, providers])

  const mutation = useMutation({
    mutationFn: createItem,
    onSuccess: data => {
      queryClient.invalidateQueries({ queryKey: ['library'] })
      const queued = data.jobs.length ? `，已排队 ${data.jobs.length} 个任务` : ''
      toast.success(`${data.created ? '已加入收藏库' : '这条内容已在收藏库'}${queued}`)
      onOpenChange(false)
      onCollected?.(data.item.id)
    },
    onError: (err: { msg?: string }) => setError(err?.msg || '收藏失败，请稍后再试'),
  })

  const folderMutation = useMutation({
    mutationFn: createCollection,
    onSuccess: created => {
      queryClient.invalidateQueries({ queryKey: ['library', 'collections'] })
      setCollectionId(created.id)
    },
    onError: (err: { msg?: string }) => setError(err?.msg || '创建收藏夹失败'),
  })

  function submit() {
    const value = url.trim()
    if (!value) {
      setError('请粘贴内容链接')
      return
    }
    setError('')
    mutation.mutate({
      url: value,
      title: title.trim(),
      collection_ids: collectionId ? [collectionId] : [],
      tags,
      archive,
      note: note && hasAi,
      style,
      quality,
      provider_id: note && hasAi ? providerId || undefined : undefined,
      model_name: note && hasAi ? modelName || undefined : undefined,
    })
  }

  const collectionOptions = [
    { value: '__none__', label: '未分类' },
    ...collections.map(entry => ({ value: entry.id, label: entry.name })),
  ]

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="lib-scroll max-h-[92vh] gap-0 overflow-y-auto border-line bg-paper p-6 sm:max-w-[580px]">
        <DialogHeader className="gap-1 text-left">
          <span className="text-[11px] font-semibold tracking-[2px] text-accent">保存有用的内容</span>
          <DialogTitle className="text-[22px] font-semibold text-ink">收进你的收藏库</DialogTitle>
          <DialogDescription className="text-[12px] text-muted">
            收藏立刻生效；归档和笔记是可选动作，失败也不会让收藏消失。
          </DialogDescription>
        </DialogHeader>

        <div className="mt-5">
          <label htmlFor="collect-url" className="mb-1.5 block text-[12px] font-medium text-ink">
            内容链接
          </label>
          <div className="relative">
            <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#a5b0a3]" />
            <input
              id="collect-url"
              autoFocus
              value={url}
              onChange={event => {
                pristineRef.current = false
                setUrl(event.target.value)
                setError('')
              }}
              onKeyDown={event => {
                if (event.key === 'Enter') submit()
              }}
              placeholder="粘贴内容链接或小红书分享文案"
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'collect-error' : undefined}
              className="lib-focus w-full rounded-[var(--radius-control)] border border-line bg-[#fafcf8] py-2.5 pl-9 pr-3 text-[13px] text-ink placeholder:text-[#a5b0a3]"
            />
          </div>
          {error && (
            <p id="collect-error" role="alert" className="mt-1.5 text-[11px] text-warn">
              {error}
            </p>
          )}
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-[1.4fr_1fr]">
          <div>
            <label htmlFor="collect-title" className="mb-1.5 block text-[12px] font-medium text-ink">
              标题 <span className="font-normal text-muted">（可选）</span>
            </label>
            <input
              id="collect-title"
              value={title}
              onChange={event => {
                pristineRef.current = false
                setTitle(event.target.value)
              }}
              maxLength={500}
              placeholder="留空则先用链接"
              className="lib-focus w-full rounded-[var(--radius-control)] border border-line bg-[#fafcf8] px-3 py-2.5 text-[13px] text-ink placeholder:text-[#a5b0a3]"
            />
          </div>
          <div>
            <span className="mb-1.5 block text-[12px] font-medium text-ink">收藏夹</span>
            <div className="flex gap-1.5">
              <div className="min-w-0 flex-1">
                <LibrarySelect
                  ariaLabel="收藏夹"
                  value={collectionId || '__none__'}
                  onChange={value => setCollectionId(value === '__none__' ? '' : value)}
                  options={collectionOptions}
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  const name = window.prompt('新建收藏夹名称')
                  if (name?.trim()) folderMutation.mutate(name.trim())
                }}
                aria-label="新建收藏夹"
                className="lib-focus grid h-[42px] w-[42px] shrink-0 place-items-center rounded-[var(--radius-control)] border border-line text-muted hover:bg-accent-soft"
              >
                <FolderPlus className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        <div className="mt-4">
          <label htmlFor="collect-tag" className="mb-1.5 block text-[12px] font-medium text-ink">
            标签 <span className="font-normal text-muted">（回车添加）</span>
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            {tags.map(tag => (
              <span key={tag} className="inline-flex items-center gap-1 rounded bg-[#f1f4ee] px-2 py-0.5 text-[10px] text-[#6b7a6b]">
                {tag}
                <button
                  type="button"
                  onClick={() => setTags(current => current.filter(value => value !== tag))}
                  aria-label={`移除标签 ${tag}`}
                  className="lib-focus text-muted hover:text-warn"
                >
                  ×
                </button>
              </span>
            ))}
            <div className="relative min-w-[140px] flex-1">
              <Tag className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#a5b0a3]" />
              <input
                id="collect-tag"
                value={tagDraft}
                onChange={event => setTagDraft(event.target.value)}
                onKeyDown={event => {
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  const value = tagDraft.trim().slice(0, 60)
                  if (!value) return
                  pristineRef.current = false
                  setTags(current => (current.includes(value) ? current : [...current, value]))
                  setTagDraft('')
                }}
                maxLength={60}
                placeholder="例如：知识管理"
                className="lib-focus w-full rounded-[var(--radius-control)] border border-line bg-[#fafcf8] py-1.5 pl-8 pr-2 text-[12px] text-ink placeholder:text-[#a5b0a3]"
              />
            </div>
          </div>
        </div>

        <fieldset className="mt-4 grid gap-2">
          <legend className="sr-only">同时执行的动作</legend>
          <label
            className={`flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-control)] border p-3 ${
              archive ? 'border-[#a9bda3] bg-[#f3f7ee]' : 'border-line'
            }`}
          >
            <input
              type="checkbox"
              checked={archive}
              onChange={event => setArchive(event.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-accent)]"
            />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
                <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                保存本地副本
              </span>
              <span className="mt-0.5 block text-[10px] leading-relaxed text-muted">
                视频保存完整媒体，文章保存正文与图片；只有校验通过才会显示“已归档”。
              </span>
            </span>
          </label>

          <label
            className={`flex items-start gap-2.5 rounded-[var(--radius-control)] border p-3 ${
              note && hasAi ? 'border-[#a9bda3] bg-[#f3f7ee]' : 'border-line'
            } ${hasAi ? 'cursor-pointer' : 'cursor-default'}`}
          >
            <input
              type="checkbox"
              checked={note && hasAi}
              disabled={!hasAi}
              onChange={event => setNoteOverride(event.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-accent)] disabled:opacity-40"
            />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                同时生成 AI 笔记
              </span>
              <span className="mt-0.5 block text-[10px] leading-relaxed text-muted">
                {hasAi
                  ? '需要先有转写文本；笔记失败可以单独重试。'
                  : '还没有可用的 AI 模型。现在可以只收藏，稍后在设置里配置模型再生成。'}
              </span>
              {!hasAi && (
                <Link
                  to="/settings"
                  className="lib-focus mt-1 inline-block text-[10px] text-accent underline"
                >
                  去配置模型
                </Link>
              )}
            </span>
          </label>
        </fieldset>

        <button
          type="button"
          onClick={() => setAdvanced(value => !value)}
          aria-expanded={advanced}
          className="lib-focus mt-3 self-start text-[11px] text-muted underline-offset-2 hover:text-accent hover:underline"
        >
          {advanced ? '收起高级选项' : '高级选项（画质、模型、笔记风格）'}
        </button>

        {advanced && (
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <div>
              <span className="mb-1.5 block text-[12px] font-medium text-ink">归档画质</span>
              <LibrarySelect
                ariaLabel="归档画质"
                value={quality || '__default__'}
                onChange={value => setQuality(value === '__default__' ? '' : value)}
                options={
                  QUALITIES.map(option => ({ ...option, value: option.value || '__default__' }))
                }
              />
            </div>
            <div>
              <span className="mb-1.5 block text-[12px] font-medium text-ink">笔记风格</span>
              <LibrarySelect
                ariaLabel="笔记风格"
                value={style || '__default__'}
                onChange={value => setStyle(value === '__default__' ? '' : value)}
                options={STYLES}
              />
            </div>
            <div>
              <span className="mb-1.5 block text-[12px] font-medium text-ink">模型提供商</span>
              <LibrarySelect
                ariaLabel="模型提供商"
                value={providerId || '__none__'}
                onChange={value => {
                  setProviderId(value === '__none__' ? '' : value)
                  setModelName('')
                }}
                options={[
                  { value: '__none__', label: hasAi ? '未选择' : '尚未配置' },
                  ...providers.map(provider => ({ value: provider.id, label: provider.name })),
                ]}
              />
            </div>
            <div>
              <span className="mb-1.5 block text-[12px] font-medium text-ink">模型</span>
              <LibrarySelect
                ariaLabel="模型"
                value={modelName || '__auto__'}
                onChange={value => setModelName(value === '__auto__' ? '' : value)}
                options={[
                  { value: '__auto__', label: '自动选择第一个模型' },
                  ...models.map(name => ({ value: name, label: name })),
                ]}
              />
            </div>
          </div>
        )}

        <p className="mt-4 rounded-md bg-[#f0f4ec] px-3 py-2.5 text-[11px] leading-relaxed text-[#6f7d6a]">
          暂时不支持自动下载的来源，也会先保存为收藏，不会丢失。
        </p>

        <DialogFooter className="mt-5 gap-2 sm:justify-end">
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="lib-focus rounded-[var(--radius-control)] border border-line px-4 py-2 text-[12px] text-ink-soft hover:bg-accent-soft"
          >
            取消
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={mutation.isPending}
            className="lib-focus inline-flex items-center gap-2 rounded-[var(--radius-control)] bg-accent px-4 py-2 text-[12px] font-medium text-white hover:bg-accent-strong disabled:opacity-60"
          >
            {mutation.isPending ? '正在加入…' : '加入收藏库'}
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
