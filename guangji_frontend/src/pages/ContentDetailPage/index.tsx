import ReadError from '@/components/library/ReadError'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Archive,
  ArrowLeft,
  ChevronDown,
  ExternalLink,
  Loader2,
  PenLine,
  Star,
  Trash2,
} from 'lucide-react'
import * as Dialog from '@radix-ui/react-dialog'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import { usePersonalNoteDraft } from '@/hooks/usePersonalNoteDraft'
import VideoWorkspace, { type LibraryAsset } from './components/VideoWorkspace'
import ArticleReader from './components/ArticleReader'
import InsightPanel from './components/InsightPanel'
import ProcessingPanel from './components/ProcessingPanel'
import { useViewPreferences } from '@/hooks/useViewPreferences'
import { ArchiveBadge, NoteBadge } from '@/pages/LibraryPage/components/StatusBadge'
import {
  archiveItem,
  getArticle,
  getItem,
  listItemAssets,
  listNotes,
  listJobs,
  savePersonalNote,
  trashItem,
  updateItem,
} from '@/services/library'
import { queryKeys } from '@/lib/queryClient'
import { apiUrl } from '@/lib/apiUrl'

const ARCHIVE_HINT: Record<string, string> = {
  none: '这份内容目前只保存了链接。原链接一旦失效，内容将无法再获取。',
  queued: '已进入归档队列，等待处理。收藏和笔记不受影响。',
  running: '正在保存原始内容，完成后会校验完整性。',
  verifying: '正在校验归档文件，通过后才会标记为已归档。',
  // "ready" deliberately has no entry: the badge already says "本地已归档", and a
  // second sentence restating it only added length, not information.
  failed: '归档没有完成，收藏与笔记仍然保留。',
  canceled: '归档已取消。可以稍后重新发起。',
  missing: '记录显示已归档，但本地文件当前不可访问。',
}

// 平台的展示名集中在这里：公众号不是 "WECHAT"，用户认的是「微信公众号」。
const PLATFORM_LABEL: Record<string, string> = {
  bilibili: 'Bilibili',
  youtube: 'YouTube',
  douyin: '抖音',
  kuaishou: '快手',
  wechat: '微信公众号',
  web: '网页',
}

// 页面状态比「归档失败」精确得多：微信的失败页也是 HTTP 200，
// 只有把这些状态显示出来，用户才知道该重试还是该放弃。
const SOURCE_STATUS_HINT: Record<string, string> = {
  xhs_restricted: '小红书暂时限制访问，请从小红书重新复制分享链接后重试。',
  deleted: '原文已被作者删除，微信侧不再提供内容。收藏仍然保留。',
  violation: '原文因违规被平台下架，无法再抓取。',
  account_closed: '发布这篇内容的公众号已注销。',
  risk_control: '微信返回了验证页，抓取被风控拦截。可以在浏览器里打开一次，稍后再重试。',
  expired: '这个分享链接已过期，请回到公众号内重新分享。',
  bad_request: '链接参数不完整，请粘贴完整文章链接。',
  migrated: '这个公众号已迁移，请用新的文章链接重新收藏。',
  empty_page: '页面没有正文，链接可能已失效。',
  low_yield: '只抓到极少内容，可能是页面结构变化或被拦截。',
  paid_preview: '这篇文章是付费或试读内容，微信只返回了前面一段，因此没有归档。',
}

export default function ContentDetailPage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const origin = (location.state as { from?: string } | null)?.from
  const back = typeof origin === 'string' && /^\/(?:queue)?(?:\?|$)/.test(origin) ? origin : '/'
  const backUrl = new URL(back, window.location.origin)
  backUrl.searchParams.set('focus', id)
  const returnPath = backUrl.pathname + backUrl.search
  const queryClient = useQueryClient()
  const [tagDraft, setTagDraft] = useState('')
  const [focus, setFocus] = useState(false)
  const [confirmTrashOpen, setConfirmTrashOpen] = useState(false)
  const detailRef = useRef<HTMLDivElement>(null)
  const toolbarRef = useRef<HTMLElement>(null)
  const seekRef = useRef<((seconds: number) => void) | null>(null)
  const registerSeek = useCallback((seek: (seconds: number) => void) => {
    seekRef.current = seek
  }, [])
  const seekTo = useCallback((seconds: number) => {
    seekRef.current?.(seconds)
    document
      .getElementById('content-player')
      ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [])

  const itemQuery = useQuery({
    queryKey: queryKeys.item(id),
    queryFn: () => getItem(id),
    enabled: Boolean(id),
    // Keep polling while any of the item's independent jobs are in flight.
    refetchInterval: query => {
      if (!query.state.data) return false
      const { archive_status, transcript_status, note_status } = query.state.data
      const pending = (value: string) => ['queued', 'running'].includes(value)
      return pending(archive_status) ||
        pending(transcript_status) ||
        pending(note_status) ||
        archive_status === 'verifying'
        ? 2500
        : false
    },
  })

  const assetsQuery = useQuery({
    queryKey: ['library', 'assets', id],
    queryFn: () => listItemAssets(id),
    enabled: Boolean(id),
  })

  const notesQuery = useQuery({
    queryKey: ['library', 'notes', id],
    queryFn: () => listNotes(id),
    enabled: Boolean(id),
    retry: false,
  })
  const hasNote = (notesQuery.data?.length ?? 0) > 0
  const jobsQuery = useQuery({
    queryKey: ['library', 'jobs', id],
    queryFn: () => listJobs(id),
    enabled: Boolean(id),
  })
  const archiveJob = (Array.isArray(jobsQuery.data) ? jobsQuery.data : []).find(job => job.kind === 'archive')
  const archiveRetryInPanel = archiveJob && ['failed', 'canceled'].includes(archiveJob.status)
  const archivePending = ['queued', 'running', 'verifying'].includes(
    itemQuery.data?.archive_status ?? ''
  )

  // Job status and job results live in separate caches. Refresh both on completion.
  const archiveStatus = itemQuery.data?.archive_status
  const transcriptStatus = itemQuery.data?.transcript_status
  const noteStatus = itemQuery.data?.note_status
  useEffect(() => {
    if (archiveStatus === 'ready' || transcriptStatus === 'ready') {
      queryClient.invalidateQueries({ queryKey: ['library', 'assets', id] })
    }
    if (archiveStatus === 'ready') {
      queryClient.invalidateQueries({ queryKey: ['library', 'article', id] })
    }
    if (transcriptStatus === 'ready') {
      queryClient.invalidateQueries({ queryKey: ['library', 'transcript', id] })
      queryClient.invalidateQueries({ queryKey: ['library', 'chapters', id] })
    }
    if (noteStatus === 'ready') {
      queryClient.invalidateQueries({ queryKey: ['library', 'notes', id] })
    }
  }, [id, archiveStatus, transcriptStatus, noteStatus, queryClient])

  useEffect(() => {
    const toolbar = toolbarRef.current
    if (!toolbar) return
    const observer = new ResizeObserver(() => {
      detailRef.current?.style.setProperty(
        '--detail-toolbar-height',
        `${toolbar.getBoundingClientRect().height}px`
      )
    })
    observer.observe(toolbar)
    return () => observer.disconnect()
  }, [itemQuery.data?.id])

  const { preferences } = useViewPreferences()
  const articleQuery = useQuery({
    queryKey: ['library', 'article', id],
    queryFn: () => getArticle(id),
    enabled:
      Boolean(id) &&
      itemQuery.data?.kind === 'article' &&
      itemQuery.data?.archive_status === 'ready',
    retry: false,
  })

  const draft = usePersonalNoteDraft(id, itemQuery.data?.personal_note.content)
  const note = draft.content
  const setNote = draft.edit

  const patch = useMutation({
    mutationFn: (payload: Parameters<typeof updateItem>[1]) => updateItem(id, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['library'] })
    },
  })

  const saveNote = useMutation({
    mutationFn: ({ itemId, content }: { itemId: string; content: string }) =>
      savePersonalNote(itemId, content),
    onSuccess: (_data, submitted) => {
      draft.saved(submitted.itemId, submitted.content)
      queryClient.invalidateQueries({ queryKey: ['library'] })
      toast.success('想法已保存')
    },
    onError: () => toast.error('保存失败，草稿仍保留，请重试'),
  })

  const draftStatus = saveNote.isPending
    ? '正在保存…'
    : saveNote.isError
      ? draft.persisted
        ? '保存失败，草稿已保存在此设备，请重试'
        : '保存失败，草稿仅保留在当前页面，请重试'
      : draft.dirty
        ? draft.persisted
          ? '草稿已保存在此设备，尚未保存到收藏库'
          : '设备存储不可用，请先保存，避免刷新后丢失'
        : '已保存到收藏库'

  const remove = useMutation({
    mutationFn: () => trashItem(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['library'] })
      toast.success('已移入回收站')
      navigate(returnPath)
    },
  })

  const archive = useMutation({
    mutationFn: () => archiveItem(id),
    onSuccess: data => {
      queryClient.invalidateQueries({ queryKey: ['library'] })
      toast.success(data.created ? '已加入归档队列' : '归档任务已在进行中')
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '无法开始归档'),
  })

  useEffect(() => {
    if (!focus) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFocus(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [focus])

  if (itemQuery.isPending && !itemQuery.isPaused) {
    return (
      <div className="bg-canvas text-muted grid h-full place-items-center">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    )
  }

  if (!itemQuery.data) {
    const missing = (itemQuery.error as { status?: number; code?: string } | null)?.status === 404
    return (
      <main className="bg-canvas grid h-full place-items-center p-6">
        <div className="text-center">
          {missing ? (
            <p className="text-ink text-[15px] font-medium">这份收藏不存在</p>
          ) : (
            <ReadError
              message="暂时无法读取这份收藏。"
              retry={() => void itemQuery.refetch()}
              pending={itemQuery.isFetching}
            />
          )}
          <Link
            to={returnPath}
            className="lib-focus text-accent mt-3 inline-block text-xs underline"
          >
            {backUrl.pathname === '/queue' ? '返回处理队列' : '返回收藏库'}
          </Link>
        </div>
      </main>
    )
  }

  const item = itemQuery.data
  const MetadataSection = item.kind === 'video' ? 'details' : 'section'

  return (
    <>
      <div ref={detailRef} className="lib-scroll bg-canvas text-ink h-dvh overflow-y-auto">
        <header
          ref={toolbarRef}
          className="detail-toolbar border-line bg-canvas/95 sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b px-4 py-3 backdrop-blur sm:px-6"
        >
          {!focus && (
            <button
              type="button"
              onClick={() => navigate(returnPath)}
              className="lib-focus text-ink-soft hover:bg-accent-soft inline-flex items-center gap-2 rounded-md px-2 py-1.5 text-[12px]"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              {backUrl.pathname === '/queue' ? '返回处理队列' : '返回收藏库'}
            </button>
          )}
          <div className={`ml-auto flex flex-wrap items-center gap-1.5 ${focus ? 'hidden' : ''}`}>
            {item.kind === 'video' && (
              <button
                type="button"
                onClick={() => {
                  const editor = document.getElementById('video-inline-note')
                  editor?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                  editor?.focus({ preventScroll: true })
                }}
                className="lib-focus bg-accent hover:bg-accent-strong inline-flex items-center gap-2 rounded-full px-4 py-2 text-[13px] font-medium text-white"
              >
                <PenLine className="h-3.5 w-3.5" aria-hidden="true" />
                我的想法
                {item.personal_note.content && (
                  <span className="h-1.5 w-1.5 rounded-full bg-white/80" aria-label="已有想法" />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => patch.mutate({ later: !item.later })}
              aria-pressed={item.later}
              className="lib-focus border-line bg-paper text-ink-soft hover:bg-accent-soft rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
            >
              {item.later ? '移出稍后看' : '稍后看'}
            </button>
            <button
              type="button"
              onClick={() => patch.mutate({ starred: !item.starred })}
              aria-pressed={item.starred}
              className="lib-focus border-line bg-paper text-ink-soft hover:bg-accent-soft inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
            >
              <Star
                className={`h-3.5 w-3.5 ${item.starred ? 'fill-[#e4c17e] text-[#b28d43]' : ''}`}
              />
              {item.starred ? '已星标' : '星标'}
            </button>
            <details className="relative">
              <summary className="lib-focus border-line bg-paper text-ink-soft cursor-pointer list-none rounded-md border px-3 py-1.5 text-xs">
                更多操作
              </summary>
              <div className="border-line bg-paper absolute top-full right-0 z-20 mt-2 grid w-40 gap-1 rounded-lg border p-2 shadow-lg">
                {item.kind !== 'video' && (
                  <button
                    type="button"
                    onClick={() => setFocus(true)}
                    className="lib-focus hover:bg-accent-soft rounded px-3 py-2 text-left text-xs"
                  >
                    专注模式
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setConfirmTrashOpen(true)}
                  className="lib-focus text-warn hover:bg-accent-soft flex items-center gap-2 rounded px-3 py-2 text-left text-xs"
                >
                  <Trash2 className="size-3.5" />
                  移入回收站
                </button>
              </div>
            </details>
          </div>
          {focus && item.kind !== 'video' && (
            <button
              type="button"
              onClick={() => setFocus(false)}
              className="lib-focus border-line bg-paper text-ink-soft hover:bg-accent-soft ml-auto rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
            >
              退出专注（Esc）
            </button>
          )}
        </header>
        {(itemQuery.isError || itemQuery.isPaused) && (
          <div className="mx-auto max-w-5xl px-4">
            <ReadError
              message="连接已中断，正在显示上次读取的内容。"
              retry={() => void itemQuery.refetch()}
              pending={itemQuery.isFetching}
            />
          </div>
        )}

        <div
          className={
            focus
              ? 'mx-auto w-full max-w-[1280px] px-6 py-5'
              : item.kind === 'video'
                ? 'mx-auto grid w-full max-w-[1440px] gap-6 px-4 py-6 sm:px-8'
                : 'mx-auto grid w-full max-w-[1280px] gap-8 px-4 py-7 sm:px-6 lg:grid-cols-[minmax(0,1fr)_340px]'
          }
        >
          {!focus && (
            <div className="col-span-full">
              <ProcessingPanel key={item.id} item={item} />
            </div>
          )}
          <main
            className={
              item.kind === 'video' && !focus
                ? 'grid min-w-0 gap-x-7 lg:grid-cols-[minmax(0,1fr)_280px] xl:grid-cols-[minmax(0,1fr)_320px]'
                : 'min-w-0'
            }
          >
            <div
              id="content-player"
              className={item.kind === 'video' ? 'min-w-0 scroll-mt-32' : 'min-w-0'}
            >
              {item.kind === 'video' ? (
                <VideoWorkspace
                  item={item}
                  assets={(assetsQuery.data ?? []) as LibraryAsset[]}
                  focus={focus}
                  onToggleFocus={() => setFocus(value => !value)}
                  onRegisterSeek={registerSeek}
                />
              ) : articleQuery.data ? (
                <>
                  {(articleQuery.isError || articleQuery.isPaused) && (
                    <ReadError
                      message="正文更新失败，正在显示上次读取的内容。"
                      retry={() => void articleQuery.refetch()}
                      pending={articleQuery.isFetching}
                    />
                  )}
                  <ArticleReader
                    item={item}
                    article={articleQuery.data}
                    readingSize={preferences.readingSize}
                    focus={focus}
                  />
                </>
              ) : item.archive_status === 'ready' ? (
                <div className="border-line bg-paper rounded-[var(--radius-card)] border p-6">
                  {articleQuery.isPending && !articleQuery.isPaused ? (
                    <p role="status" className="text-muted inline-flex items-center gap-2 text-sm">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      正在读取正文…
                    </p>
                  ) : (
                    <ReadError
                      message={
                        (articleQuery.error as { status?: number } | null)?.status === 404
                          ? '本地正文暂不可用，收藏记录仍然保留。'
                          : '暂时无法读取正文，请检查连接后重试。'
                      }
                      retry={() => void articleQuery.refetch()}
                      pending={articleQuery.isFetching}
                    />
                  )}
                  {item.source_url && (
                    <a
                      href={item.source_url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="lib-focus text-accent mt-3 inline-flex items-center gap-1 text-sm underline"
                    >
                      打开原文
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              ) : (
                <div className="border-line-strong bg-paper rounded-[var(--radius-card)] border border-dashed px-6 py-12 text-center">
                  <p className="text-ink text-[15px] font-medium">
                    {item.archive_status === 'failed'
                      ? '这条内容没有保存成功'
                      : item.archive_status === 'missing'
                        ? '本地正文文件缺失'
                        : '这条内容目前只有链接'}
                  </p>
                  <p className="text-muted mx-auto mt-2 max-w-[420px] text-[12px] leading-relaxed">
                    {item.kind === 'link' && item.platform !== 'xiaohongshu'
                      ? '这条收藏只保存了链接，没有可自动抓取的正文。你仍然可以保留它，稍后自己阅读。'
                      : item.archive_status === 'failed'
                        ? (SOURCE_STATUS_HINT[item.source_status] ??
                          '可能是原页面需要登录、已下架，或是动态页面。收藏和笔记都还在，可以稍后重试。')
                        : '正文快照尚未生成。原链接失效后，这篇文章将无法再读到内容。'}
                  </p>
                  <div className="mt-5 flex flex-wrap justify-center gap-2">
                    {(item.kind !== 'link' || item.platform === 'xiaohongshu') &&
                      !archiveRetryInPanel && (
                        <button
                          type="button"
                          onClick={() => archive.mutate()}
                          disabled={archive.isPending || archivePending}
                          className="lib-focus bg-accent hover:bg-accent-strong inline-flex items-center gap-1.5 rounded-[var(--radius-control)] px-3.5 py-2 text-[12px] font-medium text-white disabled:opacity-60"
                        >
                          <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                          {archive.isPending || archivePending
                            ? '正在保存副本…'
                            : ['failed', 'canceled', 'missing'].includes(item.archive_status)
                              ? '重试保存副本'
                              : '保存本地副本'}
                        </button>
                      )}
                    {item.source_url && (
                      <a
                        href={item.source_url}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="lib-focus border-line text-ink-soft hover:bg-accent-soft inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-3.5 py-2 text-[12px]"
                      >
                        打开原链接
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className={item.kind === 'video' ? 'flex min-w-0 flex-col' : 'min-w-0'}>
              {!focus && (
                <div className="min-w-0">
                  <span
                    className={`${item.kind === 'video' ? 'hidden' : 'mt-6 block'} text-accent text-[11px] font-semibold tracking-[2px]`}
                  >
                    {PLATFORM_LABEL[item.platform] ?? item.platform} ·{' '}
                    {item.kind === 'video'
                      ? '视频收藏'
                      : item.kind === 'article'
                        ? '文章收藏'
                        : '链接收藏'}
                  </span>
                  <h1
                    className={`text-ink text-[24px] leading-snug font-semibold tracking-[-0.4px] [overflow-wrap:anywhere] ${item.kind === 'video' ? 'mt-4 lg:mt-0' : 'mt-4'}`}
                  >
                    {item.title}
                  </h1>
                  <div className="text-muted mt-2 flex flex-wrap items-center gap-3 text-[12px]">
                    {item.kind === 'video' && (
                      <span className="text-accent">
                        {PLATFORM_LABEL[item.platform] ?? item.platform}
                      </span>
                    )}
                    <span>{item.author || '未知作者'}</span>
                    <span>收藏于 {item.created_at.slice(0, 10)}</span>
                    {item.collections.map(collection => (
                      <span key={collection.id}>{collection.name}</span>
                    ))}
                  </div>

                  <div
                    className={
                      item.kind === 'video'
                        ? 'mt-2 inline-flex flex-wrap items-center gap-1.5'
                        : 'mt-4 flex flex-wrap items-center gap-1.5'
                    }
                  >
                    {item.tags.map(tag => (
                      <span
                        key={tag}
                        className="inline-flex items-center gap-1 rounded bg-[#f1f4ee] px-2 py-0.5 text-[10px] text-[#6b7a6b]"
                      >
                        {tag}
                        <button
                          type="button"
                          aria-label={`移除标签 ${tag}`}
                          onClick={() =>
                            patch.mutate({ tags: item.tags.filter(value => value !== tag) })
                          }
                          className="lib-focus text-muted hover:text-warn"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                    <form
                      onSubmit={event => {
                        event.preventDefault()
                        const value = tagDraft.trim()
                        if (!value || item.tags.includes(value)) return
                        patch.mutate({ tags: [...item.tags, value] })
                        setTagDraft('')
                      }}
                    >
                      <input
                        value={tagDraft}
                        onChange={event => setTagDraft(event.target.value)}
                        placeholder="+ 标签"
                        aria-label="添加标签"
                        maxLength={60}
                        className="lib-focus border-line text-ink placeholder:text-muted w-[92px] rounded border border-dashed bg-transparent px-1.5 py-0.5 text-[10px]"
                      />
                    </form>
                  </div>
                  {item.kind === 'video' && item.source_url && (
                    <a
                      href={item.source_url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="lib-focus text-accent ml-4 inline-flex items-center gap-1.5 rounded py-1 text-[12px] font-medium hover:underline"
                    >
                      打开原链接
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  )}
                </div>
              )}

              {!focus && (
                <MetadataSection
                  className={
                    item.kind === 'video'
                      ? 'detail-metadata border-line mt-3 border-t pt-3'
                      : 'border-line mt-7 border-y py-4'
                  }
                >
                  {item.kind === 'video' && (
                    <summary className="lib-focus text-muted flex cursor-pointer list-none flex-wrap items-center gap-4 rounded text-[12px]">
                      <ArchiveBadge status={item.archive_status} />
                      <NoteBadge status={item.note_status} />
                      <span className="ml-auto inline-flex items-center gap-1.5">
                        本地副本与导出{' '}
                        <ChevronDown className="detail-chevron h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    </summary>
                  )}
                  <div className={item.kind === 'video' ? 'pt-4' : ''}>
                    {/*
                     * For videos the summary above already states archive and
                     * note state; repeating both here made the panel longer
                     * without telling the reader anything new. Articles have no
                     * summary, so they keep the badges.
                     */}
                    {item.kind !== 'video' && (
                      <div className="flex flex-wrap items-center gap-4">
                        <ArchiveBadge status={item.archive_status} />
                        <NoteBadge status={item.note_status} />
                      </div>
                    )}
                    {/* Only a state that needs an explanation earns a line. */}
                    {['none', 'failed', 'canceled', 'missing'].includes(item.archive_status) &&
                      item.kind === 'video' &&
                      !archiveRetryInPanel && (
                        <div className="flex flex-wrap items-center gap-3">
                          <p className="text-muted min-w-0 flex-1 text-[11px] leading-relaxed">
                            {ARCHIVE_HINT[item.archive_status] ?? ARCHIVE_HINT.none}
                          </p>
                          <button
                            type="button"
                            onClick={() => archive.mutate()}
                            disabled={archive.isPending || archivePending}
                            className="lib-focus bg-accent hover:bg-accent-strong inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] px-3 py-1.5 text-[12px] font-medium text-white disabled:opacity-60"
                          >
                            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                            {archive.isPending || archivePending
                              ? '正在保存副本…'
                              : ['failed', 'canceled', 'missing'].includes(item.archive_status)
                                ? '重试保存副本'
                                : '保存本地副本'}
                          </button>
                        </div>
                      )}

                    {!focus && (
                      <details className="mt-3 text-xs">
                        <summary className="lib-focus border-line inline-flex cursor-pointer items-center gap-1 rounded border px-3 py-2">
                          导出
                          <ChevronDown className="size-3" aria-hidden="true" />
                        </summary>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          {[
                            { kind: 'note', label: 'AI 笔记（Markdown）', ready: hasNote },
                            {
                              kind: 'transcript',
                              label: '逐字稿（TXT）',
                              ready: item.transcript_status === 'ready',
                            },
                            {
                              kind: 'subtitles',
                              label: '字幕（VTT）',
                              ready: item.transcript_status === 'ready',
                            },
                          ].map(entry =>
                            entry.ready ? (
                              <a
                                key={entry.kind}
                                href={apiUrl(`/api/library/items/${item.id}/export/${entry.kind}`)}
                                className="lib-focus border-line bg-paper text-ink-soft hover:bg-accent-soft rounded border px-2 py-1"
                              >
                                {entry.label}
                              </a>
                            ) : (
                              <span
                                key={entry.kind}
                                title="还没有可导出的内容"
                                className="border-line text-muted/60 cursor-not-allowed rounded border border-dashed px-2 py-1"
                              >
                                {entry.label}
                              </span>
                            )
                          )}
                          {item.archive_status === 'ready' ? (
                            <a
                              href={apiUrl(`/api/library/items/${item.id}/export-package.zip`)}
                              className="lib-focus border-line bg-paper text-ink-soft hover:bg-accent-soft rounded border px-2 py-1"
                            >
                              完整副本（ZIP）
                            </a>
                          ) : (
                            <span className="border-line text-muted/60 cursor-not-allowed rounded border border-dashed px-2 py-1">
                              完整副本（ZIP）
                            </span>
                          )}
                          {/* Videos already offer the source link under the title. */}
                          {item.source_url && item.kind !== 'video' && (
                            <a
                              href={item.source_url}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="lib-focus text-accent ml-auto inline-flex items-center gap-1.5 hover:underline"
                            >
                              打开原链接
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          )}
                        </div>
                      </details>
                    )}
                  </div>
                </MetadataSection>
              )}

              {item.kind === 'video' && !focus && (
                <aside
                  aria-label="随手记录"
                  className="border-line bg-paper mt-5 flex min-h-[220px] flex-1 flex-col rounded-xl border p-4"
                >
                  <label
                    htmlFor="video-inline-note"
                    className="text-ink flex items-center gap-2 text-[14px] font-semibold"
                  >
                    <PenLine className="text-accent h-3.5 w-3.5" />
                    我的想法
                  </label>
                  <textarea
                    id="video-inline-note"
                    value={note}
                    onChange={event => setNote(event.target.value)}
                    placeholder="边看边记，留下自己的理解…"
                    className="lib-scroll text-ink placeholder:text-muted/60 mt-3 min-h-[120px] w-full flex-1 resize-y border-0 bg-transparent text-[14px] leading-[1.85] focus:outline-none"
                  />
                  <div className="border-line mt-3 flex items-center justify-between gap-2 border-t pt-3">
                    <span role="status" className="text-muted text-[11px]">
                      {draftStatus}
                    </span>
                    <button
                      type="button"
                      onClick={() => saveNote.mutate({ itemId: id, content: note })}
                      disabled={saveNote.isPending || !draft.ready}
                      className="lib-focus bg-accent hover:bg-accent-strong rounded-full px-3 py-1.5 text-[12px] font-medium text-white disabled:opacity-60"
                    >
                      {saveNote.isPending ? '保存中…' : '保存想法'}
                    </button>
                  </div>
                </aside>
              )}

              {item.kind === 'video' && item.archive_status !== 'ready' && (
                <p className="mt-6 rounded-md bg-[#f0f4ec] px-4 py-3 text-[11px] leading-relaxed text-[#6f7d6a]">
                  本地播放会在完整归档通过校验后开放。在此之前这里不会显示一个无法播放的播放器。
                </p>
              )}
            </div>
          </main>

          <section aria-label="笔记、原文与个人想法" className={focus ? 'hidden' : 'min-w-0'}>
            <div
              id="content-reading"
              className={
                item.kind === 'video'
                  ? 'border-line bg-paper scroll-mt-32 rounded-[var(--radius-card)] border px-4 pb-8 sm:px-8'
                  : 'border-line bg-paper mb-6 h-[min(800px,80dvh)] min-h-[440px] overflow-hidden rounded-[var(--radius-card)] border p-4'
              }
            >
              <InsightPanel
                key={item.id}
                layout={item.kind === 'video' ? 'reader' : 'sidebar'}
                item={item}
                onSeek={seekTo}
                onJumpBlock={blockId =>
                  window.dispatchEvent(
                    new CustomEvent('library:jump-block', { detail: { blockId } })
                  )
                }
              />
            </div>
            {item.kind !== 'video' && (
              <div>
                <label
                  htmlFor="personal-note"
                  className="text-ink mb-1.5 block text-[12px] font-medium"
                >
                  我的想法
                </label>
                <textarea
                  id="personal-note"
                  value={note}
                  onChange={e => setNote(e.target.value)}
                  placeholder="哪一句触动了你？把自己的理解留在这里。"
                  className="lib-scroll border-line bg-paper text-ink min-h-[160px] w-full resize-y rounded-[var(--radius-control)] border p-3 text-[13px] leading-relaxed placeholder:text-[#a5b0a3]"
                />
                <p role="status" className="text-muted mt-2 text-[11px]">
                  {draftStatus}
                </p>
                <button
                  type="button"
                  onClick={() => saveNote.mutate({ itemId: id, content: note })}
                  disabled={saveNote.isPending || !draft.ready}
                  className="lib-focus bg-accent hover:bg-accent-strong mt-2 w-full rounded-[var(--radius-control)] px-3 py-2 text-[12px] font-medium text-white disabled:opacity-60"
                >
                  {saveNote.isPending ? '保存中…' : '保存想法'}
                </button>
              </div>
            )}
          </section>
        </div>
      </div>

      {/*
       * A destructive action asks first, in the product's own dialog rather than
       * a browser confirm(): the button sits next to 星标 / 专注模式 and was far
       * too easy to hit by accident.
       */}
      <Dialog.Root open={confirmTrashOpen} onOpenChange={setConfirmTrashOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-[#1b2a22]/30" />
          <Dialog.Content className="border-line bg-paper text-ink fixed top-1/2 left-1/2 z-50 w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-[var(--radius-card)] border p-6 shadow-[0_20px_60px_rgba(25,45,35,0.24)] focus:outline-none">
            <div className="flex items-start gap-3">
              <span className="text-warn mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#f7ece6]">
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <Dialog.Title className="text-[16px] font-semibold">移入回收站？</Dialog.Title>
                <Dialog.Description className="text-muted mt-2 text-[12px] leading-relaxed [overflow-wrap:anywhere]">
                  「{item.title}
                  」会从收藏库移到回收站，笔记与本地归档会保留，之后可以在回收站里恢复。
                </Dialog.Description>
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <Dialog.Close className="lib-focus border-line text-ink-soft hover:bg-accent-soft rounded-[var(--radius-control)] border px-3.5 py-2 text-[12px]">
                取消
              </Dialog.Close>
              <button
                type="button"
                onClick={() => remove.mutate()}
                disabled={remove.isPending}
                className="lib-focus bg-warn rounded-[var(--radius-control)] px-3.5 py-2 text-[12px] font-medium text-white hover:brightness-95 disabled:opacity-60"
              >
                {remove.isPending ? '正在移入…' : '移入回收站'}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  )
}
