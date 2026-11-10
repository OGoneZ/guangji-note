import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Archive, FolderPlus, Link2, Sparkles, Tag } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import LibrarySelect from '@/components/library/LibrarySelect'
import { createCollection, createItem, getPreferences, previewCollection } from '@/services/library'
import { getAiSettings } from '@/services/settings'

import type { CreateItemResult, LibraryCollection } from '@/types/library'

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
  const location = useLocation()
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
  const [archiveOverride, setArchiveOverride] = useState<boolean>()
  const [noteOverride, setNoteOverride] = useState<boolean>()
  const [style, setStyle] = useState('')
  const [quality, setQuality] = useState('')
  const [providerId, setProviderId] = useState('')
  const [modelName, setModelName] = useState('')
  const [advanced, setAdvanced] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState<CreateItemResult>()
  const [previewUrl, setPreviewUrl] = useState('')
  const urlInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const timer = window.setTimeout(() => setPreviewUrl(url.trim()), 280)
    return () => window.clearTimeout(timer)
  }, [url])
  const preview = useQuery({
    queryKey: ['library', 'collect-preview', previewUrl],
    queryFn: () => previewCollection(previewUrl),
    enabled: open && !saved && Boolean(previewUrl) && previewUrl === url.trim(),
    retry: false,
  })
  const recognized = previewUrl === url.trim() ? preview.data : undefined
  const existing = recognized?.existing
  const canArchive =
    (recognized?.kind !== 'link' || recognized?.platform === 'xiaohongshu') &&
    !['ready', 'queued', 'running', 'verifying'].includes(existing?.archive_status ?? '')
  const canNote =
    (recognized?.kind !== 'link' || recognized?.platform === 'xiaohongshu') &&
    !['ready', 'queued', 'running'].includes(existing?.note_status ?? '')
  const archive = canArchive && (archiveOverride ?? preferences.data?.archive_on_collect ?? true)
  const pristineRef = useRef(true)

  // "AI available" means a provider WITH a key and at least one model — the
  // built-in provider list alone is not enough.
  const providers = useMemo(
    () => (aiQuery.data?.providers ?? []).filter(provider => provider.configured),
    [aiQuery.data]
  )
  const hasAi = Boolean(aiQuery.data?.ready)
  const isXiaohongshu =
    /https?:\/\/(?:xhslink\.(?:com|cn)|(?:www\.)?(?:xiaohongshu|rednote)\.com)\//i.test(url)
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
    setArchiveOverride(undefined)
    setSaved(undefined)
    setPreviewUrl('')
    setNoteOverride(undefined)
    setStyle('')
    setQuality('')
    setProviderId('')
    setModelName('')
    setAdvanced(false)
    setError('')
  }, [open, defaultCollectionId])

  const defaultsReady = Boolean(preferences.data) && aiQuery.isSuccess
  useEffect(() => {
    if (!open || !defaultsReady || !pristineRef.current) return
    setStyle(preferences.data?.note_style ?? '')
    setProviderId(preferences.data?.note_provider_id || providers[0]?.id || '')
    setModelName(preferences.data?.note_model_name || '')
  }, [open, defaultsReady, hasAi, preferences.data, providers])

  const mutation = useMutation({
    mutationFn: createItem,
    onSuccess: data => {
      void queryClient.invalidateQueries({ queryKey: ['library'] })
      setSaved(data)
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

  function submit(mode: 'save' | 'organize' | 'missing' = 'save') {
    if (mutation.isPending || saved || !recognized) return
    const value = url.trim()
    if (!value) {
      setError('请粘贴内容链接')
      return
    }
    setError('')
    mutation.mutate({
      url: value,
      title: title.trim(),
      collection_ids: mode !== 'missing' && collectionId ? [collectionId] : [],
      tags:
        mode === 'missing'
          ? []
          : [...new Set([...tags, tagDraft.trim().slice(0, 60)].filter(Boolean))],
      archive: mode !== 'organize' && archive,
      note: mode !== 'organize' && canNote && note && hasAi,
      style,
      quality,
      provider_id: note && hasAi ? providerId || undefined : undefined,
      model_name: note && hasAi ? modelName || undefined : undefined,
    })
  }

  function openItem(itemId: string) {
    onOpenChange(false)
    onCollected?.(itemId)
  }

  function continueCollecting() {
    setSaved(undefined)
    setUrl('')
    setPreviewUrl('')
    setTitle('')
    setTagDraft('')
    setError('')
    requestAnimationFrame(() => urlInput.current?.focus())
  }

  const collectionOptions = [
    { value: '__none__', label: '未分类' },
    ...collections.map(entry => ({ value: entry.id, label: entry.name })),
  ]

  return (
    <Dialog open={open} onOpenChange={next => !mutation.isPending && onOpenChange(next)}>
      <DialogContent className="lib-scroll border-line bg-paper max-h-[92vh] gap-0 overflow-y-auto p-6 sm:max-w-[580px]">
        <DialogHeader className="gap-1 text-left">
          <span className="text-accent text-[11px] font-semibold tracking-[2px]">
            保存有用的内容
          </span>
          <DialogTitle className="text-ink text-[22px] font-semibold">收进你的收藏库</DialogTitle>
          <DialogDescription className="text-muted text-[12px]">
            收藏立刻生效；归档和笔记是可选动作，失败也不会让收藏消失。
          </DialogDescription>
        </DialogHeader>

        {saved ? (
          <div className="mt-5 grid gap-3" role="status">
            <p className="font-medium">{saved.created ? '已加入收藏库' : '已更新已有收藏'}</p>
            <p className="text-ink-soft text-sm [overflow-wrap:anywhere]">{saved.item.title}</p>
            {!!saved.jobs.length && (
              <p className="text-muted text-sm">已安排 {saved.jobs.length} 项后台任务。</p>
            )}
            {saved.warnings?.map(warning => (
              <p className="text-warn text-sm" key={warning}>
                {warning}
              </p>
            ))}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={continueCollecting}
                className="lib-focus lib-tap bg-accent rounded px-4 text-sm text-white"
              >
                继续收集
              </button>
              <button
                type="button"
                onClick={() => openItem(saved.item.id)}
                className="lib-focus lib-tap border-line rounded border px-4 text-sm"
              >
                查看详情
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="mt-5">
              <label
                htmlFor="collect-url"
                className="text-ink mb-1.5 block text-[12px] font-medium"
              >
                内容链接
              </label>
              <div className="relative">
                <Link2 className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#a5b0a3]" />
                <input
                  id="collect-url"
                  ref={urlInput}
                  autoFocus
                  maxLength={4000}
                  value={url}
                  onChange={event => {
                    pristineRef.current = false
                    setUrl(event.target.value)
                    setError('')
                  }}
                  onKeyDown={event => {
                    if (
                      event.key === 'Enter' &&
                      !event.nativeEvent.isComposing &&
                      !existing &&
                      recognized
                    )
                      submit()
                  }}
                  placeholder="粘贴内容链接或小红书分享文案"
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'collect-error' : undefined}
                  className="lib-focus border-line text-ink w-full rounded-[var(--radius-control)] border bg-[#fafcf8] py-2.5 pr-3 pl-9 text-[13px] placeholder:text-[#a5b0a3]"
                />
              </div>
              {error && (
                <p id="collect-error" role="alert" className="text-warn mt-1.5 text-[11px]">
                  {error}
                </p>
              )}
            </div>

            {recognized && (
              <div
                className="bg-accent-soft mt-3 rounded-lg px-3 py-2 text-xs [overflow-wrap:anywhere]"
                role="status"
              >
                <p className="text-accent font-medium">
                  {existing?.trashed
                    ? '这条收藏在回收站里'
                    : existing
                      ? '这条内容已在收藏库'
                      : '已识别链接'}{' '}
                  ·{' '}
                  {recognized.kind === 'video'
                    ? '视频'
                    : recognized.kind === 'article'
                      ? '文章'
                      : '链接'}{' '}
                  · {recognized.platform}
                </p>
                <p className="text-ink mt-1">{existing?.title || title.trim() || recognized.url}</p>
                {existing && (
                  <button
                    type="button"
                    onClick={() => openItem(existing.id)}
                    className="lib-focus lib-tap text-accent underline"
                  >
                    打开已有收藏
                  </button>
                )}
              </div>
            )}
            {url.trim() && !recognized && (previewUrl !== url.trim() || preview.isFetching) && (
              <p role="status" className="text-muted mt-2 text-xs">
                正在识别链接…
              </p>
            )}
            {preview.isError && previewUrl === url.trim() && !error && (
              <p role="alert" className="text-warn mt-2 text-xs">
                {(preview.error as { msg?: string }).msg || '暂时无法识别链接'}{' '}
                <button
                  type="button"
                  onClick={() => void preview.refetch()}
                  className="text-accent underline"
                >
                  重试
                </button>
              </p>
            )}
            <details className="border-line mt-4 rounded-lg border px-3 pb-3">
              <summary className="lib-focus lib-tap cursor-pointer pt-3 text-sm font-medium">
                标题、收藏夹和标签
              </summary>
              <div className="mt-4 grid gap-3 sm:grid-cols-[1.4fr_1fr]">
                <div>
                  <label
                    htmlFor="collect-title"
                    className="text-ink mb-1.5 block text-[12px] font-medium"
                  >
                    标题 <span className="text-muted font-normal">（可选）</span>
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
                    className="lib-focus border-line text-ink w-full rounded-[var(--radius-control)] border bg-[#fafcf8] px-3 py-2.5 text-[13px] placeholder:text-[#a5b0a3]"
                  />
                </div>
                <div>
                  <span className="text-ink mb-1.5 block text-[12px] font-medium">收藏夹</span>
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
                      className="lib-focus border-line text-muted hover:bg-accent-soft grid h-[42px] w-[42px] shrink-0 place-items-center rounded-[var(--radius-control)] border"
                    >
                      <FolderPlus className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>

              <div className="mt-4">
                <label
                  htmlFor="collect-tag"
                  className="text-ink mb-1.5 block text-[12px] font-medium"
                >
                  标签 <span className="text-muted font-normal">（回车添加）</span>
                </label>
                <div className="flex flex-wrap items-center gap-1.5">
                  {tags.map(tag => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 rounded bg-[#f1f4ee] px-2 py-0.5 text-[10px] text-[#6b7a6b]"
                    >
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
                    <Tag className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#a5b0a3]" />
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
                        setTags(current =>
                          current.includes(value) ? current : [...current, value]
                        )
                        setTagDraft('')
                      }}
                      maxLength={60}
                      placeholder="例如：知识管理"
                      className="lib-focus border-line text-ink w-full rounded-[var(--radius-control)] border bg-[#fafcf8] py-1.5 pr-2 pl-8 text-[12px] placeholder:text-[#a5b0a3]"
                    />
                  </div>
                </div>
              </div>
            </details>

            <fieldset className="mt-4 grid gap-2">
              <legend className="text-muted text-xs">
                {archive || (note && canNote && hasAi) ? '收藏并执行选中的动作' : '仅收藏'}
              </legend>
              <label
                className={`flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-control)] border p-3 ${
                  archive ? 'border-[#a9bda3] bg-[#f3f7ee]' : 'border-line'
                }`}
              >
                <input
                  type="checkbox"
                  checked={archive}
                  disabled={!canArchive}
                  onChange={event => setArchiveOverride(event.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-accent)]"
                />
                <span className="min-w-0 flex-1">
                  <span className="text-ink flex items-center gap-1.5 text-[12px] font-medium">
                    <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                    保存本地副本
                  </span>
                  <span className="text-muted mt-0.5 block text-[10px] leading-relaxed">
                    {canArchive
                      ? '保存视频或文章正文与图片。'
                      : '该来源仅支持保存链接，或本地副本已存在、正在处理。'}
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
                  checked={note && canNote && hasAi}
                  disabled={!hasAi || !canNote}
                  onChange={event => setNoteOverride(event.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-accent)] disabled:opacity-40"
                />
                <span className="min-w-0 flex-1">
                  <span className="text-ink flex items-center gap-1.5 text-[12px] font-medium">
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    同时生成 AI 笔记
                  </span>
                  <span className="text-muted mt-0.5 block text-[10px] leading-relaxed">
                    {aiQuery.isPending
                      ? '正在读取模型配置…'
                      : aiQuery.isError
                        ? '暂时无法读取模型配置，仍可先收藏。'
                        : hasAi
                          ? canNote
                            ? '所需的转写或归档会随笔记任务处理。'
                            : '此链接无可用正文，或笔记已存在、正在处理。'
                          : '还没有可用的 AI 模型。可以先收藏，稍后再生成笔记。'}
                  </span>
                  {aiQuery.isError && (
                    <button
                      type="button"
                      onClick={() => void aiQuery.refetch()}
                      className="lib-focus lib-tap text-accent text-xs underline"
                    >
                      重新读取模型配置
                    </button>
                  )}
                  {!hasAi && !aiQuery.isPending && !aiQuery.isError && (
                    <Link
                      to="/settings#ai"
                      state={{ from: location.pathname + location.search }}
                      className="lib-focus text-accent mt-1 inline-block text-[10px] underline"
                    >
                      配置模型服务
                    </Link>
                  )}
                </span>
              </label>
            </fieldset>

            <button
              type="button"
              onClick={() => setAdvanced(value => !value)}
              aria-expanded={advanced}
              className="lib-focus text-muted hover:text-accent mt-3 self-start text-[11px] underline-offset-2 hover:underline"
            >
              {advanced ? '收起高级选项' : '高级选项（画质、模型、笔记风格）'}
            </button>

            {advanced && (
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                <div>
                  <span className="text-ink mb-1.5 block text-[12px] font-medium">归档画质</span>
                  <LibrarySelect
                    ariaLabel="归档画质"
                    value={quality || '__default__'}
                    onChange={value => setQuality(value === '__default__' ? '' : value)}
                    options={QUALITIES.map(option => ({
                      ...option,
                      value: option.value || '__default__',
                    }))}
                  />
                </div>
                <div>
                  <span className="text-ink mb-1.5 block text-[12px] font-medium">笔记风格</span>
                  <LibrarySelect
                    ariaLabel="笔记风格"
                    value={style || '__default__'}
                    onChange={value => setStyle(value === '__default__' ? '' : value)}
                    options={STYLES}
                  />
                </div>
                <div>
                  <span className="text-ink mb-1.5 block text-[12px] font-medium">模型服务</span>
                  <LibrarySelect
                    ariaLabel="模型服务"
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
                  <span className="text-ink mb-1.5 block text-[12px] font-medium">模型</span>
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
                disabled={mutation.isPending}
                className="lib-focus border-line text-ink-soft hover:bg-accent-soft rounded-[var(--radius-control)] border px-4 py-2 text-[12px]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => submit(existing ? 'organize' : 'save')}
                disabled={
                  mutation.isPending ||
                  !recognized ||
                  (Boolean(existing && !existing.trashed) &&
                    !collectionId &&
                    !tags.length &&
                    !tagDraft.trim())
                }
                className="lib-focus bg-accent hover:bg-accent-strong inline-flex items-center gap-2 rounded-[var(--radius-control)] px-4 py-2 text-[12px] font-medium text-white disabled:opacity-60"
              >
                {mutation.isPending
                  ? '正在保存…'
                  : existing?.trashed
                    ? '恢复收藏'
                    : existing
                      ? '更新收藏夹与标签'
                      : '加入收藏库'}
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
              {existing && (archive || (note && canNote && hasAi)) && (
                <button
                  type="button"
                  disabled={mutation.isPending}
                  onClick={() => submit('missing')}
                  className="lib-focus lib-tap border-line rounded border px-4 text-xs"
                >
                  {archive && note && canNote && hasAi
                    ? '保存副本并生成 AI 笔记'
                    : archive
                      ? '保存本地副本'
                      : '生成 AI 笔记'}
                </button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
