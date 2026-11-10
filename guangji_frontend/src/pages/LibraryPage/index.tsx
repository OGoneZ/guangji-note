import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowRight,
  CheckSquare,
  LayoutGrid,
  List,
  Loader2,
  Menu,
  Plus,
  Search,
  SlidersHorizontal,
  SquareX,
} from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { LIBRARY_CACHE_PREFIX } from '@/lib/libraryCache'
import ReadError from '@/components/library/ReadError'
import LibrarySelect from '@/components/library/LibrarySelect'
import ContentCard from './components/ContentCard'
import CollectDialog from './components/CollectDialog'
import LibrarySidebar, { type LibraryNav } from './components/LibrarySidebar'
import {
  bulkAction,
  createCollection,
  getQueue,
  getFacets,
  listCollections,
  listItems,
  updateItem,
} from '@/services/library'
import { queryKeys } from '@/lib/queryClient'
import { useViewPreferences } from '@/hooks/useViewPreferences'
import { useOnlineStatus } from '@/hooks/useOnlineStatus'
import type { ContentItem, ItemKind, LibraryFilters } from '@/types/library'

const NAV_TITLES: Record<string, { title: string; hint: string }> = {
  all: { title: '留住每一次发现', hint: '视频、文章与自己的思考，在这里慢慢连接。' },
  later: { title: '留给下一段空闲', hint: '先收好，等有整块时间再认真看。' },
  starred: { title: '值得反复回看的内容', hint: '你标记过的，最想再打开的那些。' },
  archived: { title: '不依赖原链接的收藏', hint: '这些内容的完整副本已经保存在本地。' },
}

const KIND_TABS: { value: '' | ItemKind; label: string }[] = [
  { value: '', label: '全部' },
  { value: 'video', label: '视频' },
  { value: 'article', label: '文章' },
]

function navFromParams(params: URLSearchParams): LibraryNav {
  const view = params.get('view') ?? 'all'
  if (view.startsWith('collection:')) {
    return {
      type: 'collection',
      id: view.slice('collection:'.length),
      name: params.get('name') ?? '收藏夹',
    }
  }
  if (view === 'later' || view === 'starred' || view === 'archived') return { type: view }
  return { type: 'all' }
}

export default function LibraryPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [params, setParams] = useSearchParams()
  const { preferences } = useViewPreferences()

  const nav = navFromParams(params)
  const kind = (params.get('kind') ?? '') as '' | ItemKind
  const platform = params.get('platform') ?? ''
  const tag = params.get('tag') ?? ''
  const sort = (params.get('sort') ?? 'new') as 'new' | 'old'
  const layout = (params.get('layout') ?? 'grid') as 'grid' | 'list'
  const urlQuery = params.get('q') ?? ''

  const [search, setSearch] = useState(urlQuery)
  const [collectOpen, setCollectOpen] = useState(false)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [confirmTrash, setConfirmTrash] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const online = useOnlineStatus()
  const [navOpen, setNavOpen] = useState(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  // Keep the input in sync when the URL changes (back/forward navigation).
  useEffect(() => setSearch(urlQuery), [urlQuery])

  const updateParams = useCallback(
    (patch: Record<string, string | null>) => {
      setParams(
        current => {
          const next = new URLSearchParams(current)
          if (['q', 'kind', 'tag', 'platform', 'sort'].some(key => key in patch))
            next.delete('focus')
          for (const [key, value] of Object.entries(patch)) {
            if (value === null || value === '') next.delete(key)
            else next.set(key, value)
          }
          return next
        },
        { replace: true }
      )
    },
    [setParams]
  )

  useEffect(() => {
    if (search.trim() === urlQuery) return
    const timer = window.setTimeout(() => updateParams({ q: search.trim() || null }), 250)
    return () => window.clearTimeout(timer)
  }, [search, urlQuery, updateParams])

  const filters: LibraryFilters = useMemo(
    () => ({
      q: urlQuery,
      kind,
      platform,
      tag,
      sort,
      later: nav.type === 'later' ? true : undefined,
      starred: nav.type === 'starred' ? true : undefined,
      archive_status: nav.type === 'archived' ? 'ready' : '',
      collection_id: nav.type === 'collection' ? nav.id : '',
      limit: 24,
    }),
    [urlQuery, kind, platform, tag, sort, nav]
  )

  const scope = JSON.stringify(filters)
  const cacheKey = `${LIBRARY_CACHE_PREFIX}${scope}`
  useEffect(() => {
    if (selected.length) toast('筛选已更改，已清除选择', { id: 'library-selection' })
    setSelected([])
    setConfirmTrash(false)
    // Only a change to the result set should clear the selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope])
  const itemsQuery = useInfiniteQuery({
    queryKey: queryKeys.items(filters as Record<string, unknown>),
    initialPageParam: '',
    queryFn: ({ pageParam }) => listItems({ ...filters, cursor: pageParam as string }),
    getNextPageParam: lastPage => lastPage.next_cursor ?? undefined,
    initialData: () => {
      // Reopening offline should still show what was last loaded, clearly labelled.
      try {
        const raw = localStorage.getItem(cacheKey)
        if (!raw) return undefined
        const page = JSON.parse(raw)
        return Array.isArray(page.items) ? { pages: [page], pageParams: [''] } : undefined
      } catch {
        return undefined
      }
    },
    initialDataUpdatedAt: () => {
      try {
        return JSON.parse(localStorage.getItem(cacheKey) ?? '{}').cached_at ?? 0
      } catch {
        return 0
      }
    },
    refetchOnMount: 'always',
  })
  const cachedPages = itemsQuery.data

  useEffect(() => {
    const firstPage = cachedPages?.pages?.[0]
    if (!firstPage || !itemsQuery.isFetchedAfterMount || itemsQuery.isError) return
    try {
      localStorage.setItem(
        cacheKey,
        JSON.stringify({ ...firstPage, cached_at: itemsQuery.dataUpdatedAt })
      )
    } catch {
      // Quota or private mode: caching is best-effort.
    }
  }, [
    cacheKey,
    cachedPages,
    itemsQuery.isFetchedAfterMount,
    itemsQuery.isError,
    itemsQuery.dataUpdatedAt,
  ])

  // Returning from a detail page should land where the user left off.
  const scrollParams = new URLSearchParams(params)
  const focusId = scrollParams.get('focus')
  scrollParams.delete('focus')
  const from = `/${scrollParams.size ? `?${scrollParams}` : ''}`
  const scrollKey = `guangji.library.scroll:${scrollParams}`
  const restored = useRef('')
  useEffect(() => {
    if (!cachedPages?.pages.length || restored.current === scrollKey) return
    restored.current = scrollKey
    const saved = Number(sessionStorage.getItem(scrollKey) ?? '0')
    scrollRef.current?.scrollTo({ top: saved })
    if (focusId) {
      const card = scrollRef.current?.querySelector<HTMLElement>(
        `[data-item-id="${CSS.escape(focusId)}"] a`
      )
      card?.focus({ preventScroll: saved > 0 })
    }
  }, [scrollKey, focusId, cachedPages])

  useEffect(() => {
    const node = scrollRef.current
    if (!node) return
    let frame = 0
    const onScroll = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        sessionStorage.setItem(scrollKey, String(node.scrollTop))
      })
    }
    node.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      node.removeEventListener('scroll', onScroll)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [scrollKey])

  // Fetched separately so "continue" is never limited to the first page.
  // Any `['library']` invalidation also matches this prefix, so trash / star /
  // progress saves refresh it without a dedicated call.
  const resumeQuery = useQuery({
    queryKey: ['library', 'resume'],
    queryFn: () => listItems({ in_progress: true, limit: 2 }),
    enabled: nav.type === 'all' && !urlQuery && !kind && !platform && !tag,
  })

  const facetsQuery = useQuery({ queryKey: queryKeys.facets(), queryFn: getFacets })
  const jobsQuery = useQuery({
    queryKey: ['library', 'jobs', 'summary'],
    queryFn: () => getQueue('active'),
    refetchInterval: 8000,
  })
  const collectionsQuery = useQuery({ queryKey: queryKeys.collections(), queryFn: listCollections })

  const starMutation = useMutation({
    mutationFn: (item: ContentItem) => updateItem(item.id, { starred: !item.starred }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['library'] }),
  })

  const collectionMutation = useMutation({
    mutationFn: createCollection,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['library'] }),
  })

  const bulkMutation = useMutation({
    mutationFn: (payload: {
      ids: string[]
      action: Parameters<typeof bulkAction>[1]
      collectionId?: string
    }) => bulkAction(payload.ids, payload.action, payload.collectionId),
    onSuccess: result => {
      if (result.action === 'trash') {
        toast(
          t => (
            <div className="flex items-center gap-3">
              <span>已将 {result.updated} 条收藏移入回收站</span>
              <button
                type="button"
                className="text-accent underline"
                onClick={async () => {
                  toast.dismiss(t.id)
                  try {
                    const restored = await bulkAction(result.item_ids, 'restore')
                    toast.success(`已恢复 ${restored.updated} 条收藏`)
                    void queryClient.invalidateQueries({ queryKey: ['library'] })
                  } catch {
                    toast.error('撤销失败，可在回收站重试')
                  }
                }}
              >
                撤销
              </button>
            </div>
          ),
          { duration: 8000 }
        )
      } else toast.success(`已更新 ${result.updated} 条收藏`)
      setConfirmTrash(false)
      setSelected([])
      setSelectionMode(false)
      void queryClient.invalidateQueries({ queryKey: ['library'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '批量操作失败'),
  })

  const facets = facetsQuery.data
  const items = useMemo(
    () => itemsQuery.data?.pages.flatMap(page => page.items) ?? [],
    [itemsQuery.data]
  )

  const visibleSelected = items.filter(item => selected.includes(item.id)).map(item => item.id)
  const resumable =
    nav.type === 'all' && !urlQuery && !kind && !platform && !tag
      ? (resumeQuery.data?.items ?? [])
      : []
  const isEmptyLibrary = facets?.total === 0 && !urlQuery && !itemsQuery.isError && online
  const filterCount = Number(Boolean(platform)) + Number(Boolean(tag)) + Number(sort !== 'new')
  function clearFilters() {
    setSearch('')
    updateParams({ q: null, kind: null, platform: null, tag: null, sort: null })
  }
  const queueCounts = {
    active: jobsQuery.data?.counts?.active ?? 0,
    failed: jobsQuery.data?.counts?.attention ?? 0,
  }
  const activeTitle =
    nav.type === 'collection' ? nav.name : (NAV_TITLES[nav.type]?.title ?? '我的收藏')
  const activeHint =
    nav.type === 'collection' ? '这个收藏夹里的内容。' : (NAV_TITLES[nav.type]?.hint ?? '')

  const platformOptions = [
    { value: '__all__', label: '所有来源' },
    ...(facets?.platforms ?? []).map(entry => ({
      value: entry.platform,
      label: `${entry.platform === 'web' ? '网页' : entry.platform === 'wechat' ? '公众号' : entry.platform === 'xiaohongshu' ? '小红书' : entry.platform}（${entry.count}）`,
    })),
  ]
  const sortOptions = [
    { value: 'new', label: '最近收藏' },
    { value: 'old', label: '最早收藏' },
  ]
  const tagOptions = [
    { value: '__all__', label: '所有标签' },
    ...(facets?.tags ?? []).map(entry => ({
      value: entry.name,
      label: `${entry.name}（${entry.count}）`,
    })),
  ]
  const folderOptions = (collectionsQuery.data ?? []).map(entry => ({
    value: entry.id,
    label: entry.name,
  }))

  function toggleSelected(id: string) {
    if (selected.length >= 200 && !selected.includes(id)) {
      toast.error('每次最多选择 200 条收藏')
      return
    }
    setSelected(current =>
      current.includes(id) ? current.filter(v => v !== id) : [...current, id]
    )
  }

  const sidebar = (
    <LibrarySidebar
      nav={nav}
      facets={facets}
      queueCounts={queueCounts}
      onNavigate={next => {
        setNavOpen(false)
        updateParams({
          view:
            next.type === 'collection'
              ? `collection:${next.id}`
              : next.type === 'all'
                ? null
                : next.type,
          name: next.type === 'collection' ? next.name : null,
          focus: null,
        })
      }}
      onCreateCollection={async name => {
        await collectionMutation.mutateAsync(name)
      }}
    />
  )
  const filterControls = (
    <>
      <LibrarySelect
        variant="filter"
        ariaLabel="来源"
        value={platform || '__all__'}
        onChange={value => updateParams({ platform: value === '__all__' ? null : value })}
        options={platformOptions}
      />
      <LibrarySelect
        variant="filter"
        ariaLabel="标签"
        value={tag || '__all__'}
        onChange={value => updateParams({ tag: value === '__all__' ? null : value })}
        options={tagOptions}
      />
      <LibrarySelect
        variant="filter"
        ariaLabel="排序"
        value={sort}
        onChange={value => updateParams({ sort: value === 'new' ? null : value })}
        options={sortOptions}
      />
      <div className="border-line flex w-fit rounded-md border p-0.5">
        {(['grid', 'list'] as const).map(option => (
          <button
            key={option}
            type="button"
            onClick={() => updateParams({ layout: option === 'grid' ? null : option })}
            aria-pressed={layout === option}
            aria-label={option === 'grid' ? '网格视图' : '列表视图'}
            className={`lib-focus lib-tap-square grid h-7 w-8 place-items-center rounded ${layout === option ? 'bg-paper text-accent shadow-sm' : 'text-muted'}`}
          >
            {option === 'grid' ? <LayoutGrid className="size-4" /> : <List className="size-4" />}
          </button>
        ))}
      </div>
    </>
  )

  return (
    <div className="bg-canvas text-ink flex h-dvh">
      <div className="hidden h-full md:flex">{sidebar}</div>
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="border-line flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 md:gap-3 md:px-8 md:py-3">
          <Dialog open={navOpen} onOpenChange={setNavOpen}>
            <DialogTrigger
              aria-label="打开导航"
              className="lib-focus lib-tap text-ink-soft hover:bg-accent-soft grid size-11 place-items-center rounded-md md:hidden"
            >
              <Menu className="size-5" />
            </DialogTrigger>
            <DialogContent
              showCloseButton={false}
              className="bg-shell inset-y-0 top-0 left-0 flex h-dvh w-fit max-w-[85vw] translate-x-0 translate-y-0 flex-col gap-0 rounded-none p-0 md:hidden"
            >
              <DialogTitle className="sr-only">收藏库导航</DialogTitle>
              <DialogDescription className="sr-only">切换收藏库视图</DialogDescription>
              <DialogClose className="lib-focus lib-tap text-accent border-line w-full border-b px-3 text-left text-xs">
                关闭导航
              </DialogClose>
              <div className="min-h-0 flex-1 overflow-y-auto">{sidebar}</div>
            </DialogContent>
          </Dialog>
          <div className="text-muted border-line bg-paper order-3 flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-lg border px-3 md:order-none md:w-auto md:flex-1">
            <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
            <input
              value={search}
              maxLength={200}
              onChange={event => setSearch(event.target.value)}
              placeholder="搜索标题、正文、笔记…"
              aria-label="搜索收藏"
              className="lib-focus text-ink placeholder:text-muted w-full max-w-[520px] bg-transparent text-[13px]"
            />
          </div>
          <button
            type="button"
            onClick={() => setCollectOpen(true)}
            className="lib-focus lib-tap bg-accent hover:bg-accent-strong inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] px-3.5 py-2 text-[12px] font-medium text-white"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            添加收藏
          </button>
        </header>

        {selectionMode && (
          <div className="border-line bg-accent-soft flex flex-wrap items-center gap-2 border-b px-4 py-2.5 text-[12px] md:px-8">
            <span className="text-ink-soft">已选择 {visibleSelected.length} 条</span>
            <div className="w-[180px]">
              <LibrarySelect
                ariaLabel="加入收藏夹"
                variant="filter"
                value=""
                placeholder="加入收藏夹…"
                options={folderOptions}
                onChange={value => {
                  if (!visibleSelected.length || bulkMutation.isPending) {
                    toast.error('请先选择内容')
                    return
                  }
                  bulkMutation.mutate({
                    ids: visibleSelected,
                    action: 'add_collection',
                    collectionId: value,
                  })
                }}
              />
            </div>
            <button
              type="button"
              disabled={!visibleSelected.length || bulkMutation.isPending}
              onClick={() => bulkMutation.mutate({ ids: visibleSelected, action: 'later' })}
              className="lib-focus border-line bg-paper rounded-md border px-2.5 py-1.5 disabled:opacity-50"
            >
              稍后看
            </button>
            <button
              type="button"
              disabled={!visibleSelected.length || bulkMutation.isPending}
              onClick={() => setConfirmTrash(true)}
              className="lib-focus border-line bg-paper text-warn rounded-md border px-2.5 py-1.5 disabled:opacity-50"
            >
              移入回收站
            </button>
            <button
              type="button"
              onClick={() => {
                setSelected([])
                setSelectionMode(false)
              }}
              className="lib-focus text-muted hover:text-ink ml-auto"
            >
              退出批量选择
            </button>
          </div>
        )}

        <div ref={scrollRef} className="lib-scroll flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[1500px] px-4 py-5 md:px-8 md:py-7">
            <section className="mb-6">
              <span className="text-accent text-[11px] font-semibold tracking-[2px]">
                A PLACE FOR WHAT MATTERS
              </span>
              <h1 className="text-ink mt-1.5 text-[30px] font-semibold tracking-[-0.5px]">
                {activeTitle}
              </h1>
              <p className="text-muted mt-1 text-[13px]">{activeHint}</p>
            </section>

            {(!online || itemsQuery.isError || itemsQuery.isPaused) && (
              <ReadError
                message={
                  cachedPages?.pages.some(page => page.items.length)
                    ? `连接暂不可用，正在显示上次加载的收藏${itemsQuery.dataUpdatedAt ? `（${new Date(itemsQuery.dataUpdatedAt).toLocaleString('zh-CN')}）` : ''}。`
                    : '暂时无法读取收藏库。'
                }
                retry={() => void itemsQuery.refetch()}
                pending={itemsQuery.isFetching}
              />
            )}

            {isEmptyLibrary ? (
              <section className="border-line-strong bg-paper/60 rounded-[var(--radius-card)] border border-dashed px-6 py-16 text-center">
                <h2 className="text-ink text-[18px] font-semibold">收藏库还是空的</h2>
                <p className="text-muted mx-auto mt-2 max-w-[420px] text-[12px] leading-relaxed">
                  把你在各个平台看到的视频和文章收进来。本地归档与 AI 笔记都可以之后单独补做，
                  不会影响收藏本身。
                </p>
                <button
                  type="button"
                  onClick={() => setCollectOpen(true)}
                  className="lib-focus bg-accent hover:bg-accent-strong mt-6 inline-flex items-center gap-1.5 rounded-[var(--radius-control)] px-4 py-2.5 text-[12px] font-medium text-white"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  收集第一份内容
                </button>
              </section>
            ) : (
              <>
                {resumable.length > 0 && !urlQuery && (
                  <section aria-label="继续观看和阅读" className="mb-7 grid gap-4 md:grid-cols-2">
                    {resumable.map(item => {
                      const position = Math.floor(item.position_seconds ?? 0)
                      const percent = item.duration_seconds
                        ? Math.min(100, (position / item.duration_seconds) * 100)
                        : item.reading_percent
                      const progressLabel =
                        item.kind === 'video'
                          ? `已看到 ${Math.floor(position / 60)}:${String(position % 60).padStart(2, '0')}`
                          : (item.reading_location ?? '已保存上次阅读位置')
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => navigate(`/items/${item.id}`, { state: { from } })}
                          className="lib-focus border-line bg-paper hover:border-line-strong flex items-center gap-4 rounded-[var(--radius-card)] border p-3 text-left"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="text-accent block text-[10px]">
                              {item.kind === 'video' ? '继续观看' : '继续阅读'}
                            </span>
                            <span className="text-ink mt-0.5 block truncate text-[13px] font-medium">
                              {item.title}
                            </span>
                            <span
                              className="text-muted mt-1 block truncate text-xs"
                              title={progressLabel}
                            >
                              {progressLabel}
                            </span>
                            {typeof percent === 'number' && (
                              <progress
                                className="processing-progress mt-1.5 block h-[3px] w-full max-w-[180px]"
                                aria-label="阅读或观看进度"
                                value={percent}
                                max={100}
                              />
                            )}
                          </span>
                          <ArrowRight className="text-muted h-4 w-4 shrink-0" aria-hidden="true" />
                        </button>
                      )
                    })}
                  </section>
                )}

                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-ink flex items-baseline gap-2.5 text-[15px] font-semibold">
                    {nav.type === 'collection' ? '这个收藏夹' : '我的收藏'}
                    <span className="text-muted text-[11px] font-normal">
                      {itemsQuery.isFetching && (
                        <Loader2 className="mr-1 inline h-3 w-3 animate-spin" />
                      )}
                      {cachedPages?.pages[0]?.total !== undefined
                        ? `已加载 ${items.length} / ${cachedPages.pages[0].total}`
                        : `已加载 ${items.length} 份`}
                    </span>
                  </h2>

                  <button
                    type="button"
                    onClick={() => {
                      setSelectionMode(value => !value)
                      setSelected([])
                    }}
                    aria-pressed={selectionMode}
                    className={`lib-focus lib-tap inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 py-1 text-[12px] ${
                      selectionMode
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-line bg-paper text-ink-soft'
                    }`}
                  >
                    {selectionMode ? (
                      <SquareX className="h-4 w-4" />
                    ) : (
                      <CheckSquare className="h-4 w-4" />
                    )}
                    批量整理
                  </button>
                  <div className="flex w-full flex-wrap items-center justify-between gap-2 md:w-auto">
                    <div className="flex gap-0.5" role="tablist" aria-label="内容类型">
                      {KIND_TABS.map(tab => (
                        <button
                          key={tab.value || 'all'}
                          type="button"
                          role="tab"
                          aria-selected={kind === tab.value}
                          onClick={() => updateParams({ kind: tab.value || null })}
                          className={`lib-focus lib-tap min-w-[44px] rounded-md px-2 py-1.5 text-[12px] whitespace-nowrap transition-colors ${
                            kind === tab.value
                              ? 'bg-accent-soft text-accent font-semibold'
                              : 'text-muted hover:bg-[#eef1eb]'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    <div className="hidden flex-wrap items-center gap-2 md:flex">
                      {filterControls}
                    </div>
                    <Dialog open={filterOpen} onOpenChange={setFilterOpen}>
                      <DialogTrigger className="lib-focus lib-tap border-line bg-paper flex items-center gap-1.5 rounded-md border px-3 text-xs md:hidden">
                        <SlidersHorizontal className="size-4" /> 筛选
                        {filterCount ? `（${filterCount}）` : ''}
                      </DialogTrigger>
                      <DialogContent className="bg-paper">
                        <DialogTitle>筛选与排序</DialogTitle>
                        <DialogDescription>筛选会立即应用到收藏列表。</DialogDescription>
                        <div className="grid gap-3">{filterControls}</div>
                        <DialogClose className="lib-focus lib-tap bg-accent rounded text-sm text-white">
                          查看结果
                        </DialogClose>
                      </DialogContent>
                    </Dialog>
                  </div>
                </div>
                {(urlQuery || kind || filterCount > 0) && (
                  <div className="text-muted mb-3 flex flex-wrap items-center gap-2 text-xs">
                    {urlQuery && <span>关键词「{urlQuery}」</span>}
                    {platform && (
                      <span>
                        {platformOptions.find(option => option.value === platform)?.label ??
                          platform}
                      </span>
                    )}
                    {tag && <span>标签「{tag}」</span>}
                    {sort === 'old' && <span>最早收藏优先</span>}
                    <button
                      type="button"
                      onClick={clearFilters}
                      className="lib-focus lib-tap text-accent underline"
                    >
                      清除筛选
                    </button>
                  </div>
                )}

                {itemsQuery.isPending ? (
                  <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                    {[0, 1, 2].map(index => (
                      <div
                        key={index}
                        className="h-[300px] animate-pulse rounded-[var(--radius-card)] bg-[#eceee9]"
                      />
                    ))}
                  </div>
                ) : items.length === 0 && !itemsQuery.isError && online && !itemsQuery.isPaused ? (
                  <div className="border-line bg-paper rounded-[var(--radius-card)] border border-dashed px-6 py-14 text-center">
                    <p className="text-ink text-[14px] font-medium">没有匹配的内容</p>
                    <p className="text-muted mt-1.5 text-[12px]">
                      试试其他关键词，或换一个筛选条件。
                    </p>
                  </div>
                ) : (
                  <div
                    className={
                      layout === 'grid'
                        ? `grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 ${
                            preferences.density === 'compact' ? 'gap-3' : 'gap-5'
                          }`
                        : `flex flex-col ${preferences.density === 'compact' ? 'gap-1.5' : 'gap-2.5'}`
                    }
                  >
                    {items.map(item => (
                      <ContentCard
                        key={item.id}
                        item={item}
                        view={layout}
                        from={from}
                        selectable={selectionMode}
                        selected={selected.includes(item.id)}
                        onSelect={toggleSelected}
                        onToggleStar={target => starMutation.mutate(target)}
                      />
                    ))}
                  </div>
                )}

                {itemsQuery.hasNextPage && (
                  <div className="mt-6 text-center">
                    <button
                      type="button"
                      onClick={() => itemsQuery.fetchNextPage()}
                      disabled={itemsQuery.isFetchingNextPage}
                      className="lib-focus border-line bg-paper text-ink-soft hover:bg-accent-soft rounded-[var(--radius-control)] border px-4 py-2 text-[12px] disabled:opacity-60"
                    >
                      {itemsQuery.isFetchingNextPage ? '正在加载…' : '加载更多'}
                    </button>
                  </div>
                )}
              </>
            )}

            <footer className="text-muted mt-10 flex flex-wrap justify-between gap-3 text-[10px]">
              <span>保留原内容，也保留自己的理解。</span>
              <span>本地优先 · 归档状态与笔记状态分别记录</span>
            </footer>
          </div>
        </div>
      </main>

      <Dialog
        open={confirmTrash}
        onOpenChange={next => !bulkMutation.isPending && setConfirmTrash(next)}
      >
        <DialogContent className="bg-paper" showCloseButton={false}>
          <DialogTitle>移入回收站</DialogTitle>
          <DialogDescription>
            将 {visibleSelected.length} 条选中的收藏移入回收站。之后仍可恢复。
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <DialogClose
              disabled={bulkMutation.isPending}
              className="lib-focus lib-tap border-line rounded border px-3"
            >
              取消
            </DialogClose>
            <button
              type="button"
              disabled={!visibleSelected.length || bulkMutation.isPending}
              onClick={() => bulkMutation.mutate({ ids: visibleSelected, action: 'trash' })}
              className="lib-focus lib-tap bg-warn rounded px-3 text-white disabled:opacity-50"
            >
              确认移入
            </button>
          </div>
        </DialogContent>
      </Dialog>
      <CollectDialog
        open={collectOpen}
        onOpenChange={setCollectOpen}
        collections={collectionsQuery.data ?? []}
        defaultCollectionId={nav.type === 'collection' ? nav.id : ''}
        onCollected={itemId => navigate(`/items/${itemId}`, { state: { from } })}
      />
    </div>
  )
}
