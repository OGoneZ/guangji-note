import { useEffect, useMemo, useRef, useState } from 'react'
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
  SquareX,
} from 'lucide-react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import LibrarySelect from '@/components/library/LibrarySelect'
import ContentCard from './components/ContentCard'
import CollectDialog from './components/CollectDialog'
import LibrarySidebar, { type LibraryNav } from './components/LibrarySidebar'
import {
  bulkAction,
  createCollection,
  listJobs,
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
  const location = useLocation()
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
  const online = useOnlineStatus()
  const [navOpen, setNavOpen] = useState(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  // Keep the input in sync when the URL changes (back/forward navigation).
  useEffect(() => setSearch(urlQuery), [urlQuery])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = search.trim()
      if (next === urlQuery) return
      updateParams({ q: next || null })
    }, 250)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search])

  function updateParams(patch: Record<string, string | null>) {
    const next = new URLSearchParams(params)
    for (const [key, value] of Object.entries(patch)) {
      if (value === null || value === '') next.delete(key)
      else next.set(key, value)
    }
    setParams(next, { replace: true })
  }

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

  const cacheKey = `guangji.library.cache:${JSON.stringify(filters)}`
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
        return { pages: [JSON.parse(raw)], pageParams: [''] }
      } catch {
        return undefined
      }
    },
    initialDataUpdatedAt: 0,
  })
  const cachedPages = itemsQuery.data

  useEffect(() => {
    const firstPage = cachedPages?.pages?.[0]
    if (!firstPage) return
    try {
      localStorage.setItem(cacheKey, JSON.stringify(firstPage))
    } catch {
      // Quota or private mode: caching is best-effort.
    }
  }, [cacheKey, cachedPages])

  // Returning from a detail page should land where the user left off.
  const scrollKey = `guangji.library.scroll:${params.toString()}`
  useEffect(() => {
    const saved = Number(sessionStorage.getItem(scrollKey) ?? '0')
    if (saved > 0) scrollRef.current?.scrollTo({ top: saved })
  }, [scrollKey])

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
    enabled: !urlQuery,
  })

  const facetsQuery = useQuery({ queryKey: queryKeys.facets(), queryFn: getFacets })
  const jobsQuery = useQuery({
    queryKey: ['library', 'jobs', 'summary'],
    queryFn: () => listJobs(),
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
    mutationFn: (payload: { action: Parameters<typeof bulkAction>[1]; collectionId?: string }) =>
      bulkAction(selected, payload.action, payload.collectionId ?? ''),
    onSuccess: result => {
      toast.success(`已更新 ${result.updated} 条收藏`)
      setSelected([])
      setSelectionMode(false)
      queryClient.invalidateQueries({ queryKey: ['library'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '批量操作失败'),
  })

  const facets = facetsQuery.data
  const items = useMemo(
    () => itemsQuery.data?.pages.flatMap(page => page.items) ?? [],
    [itemsQuery.data]
  )

  // Opening a card remembers where the user was, so "返回" can restore it.
  useEffect(() => {
    if (!navOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setNavOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [navOpen])

  useEffect(() => {
    const target = new URLSearchParams(location.search).get('focus')
    if (!target) return
    const node = document.querySelector<HTMLElement>(`[data-item-id="${target}"] a`)
    node?.focus()
  }, [location.search])
  const resumable = resumeQuery.data?.items ?? []
  const isEmptyLibrary = facets?.total === 0 && !urlQuery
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
    setSelected(current =>
      current.includes(id) ? current.filter(v => v !== id) : [...current, id]
    )
  }

  return (
    <div className="bg-canvas text-ink flex h-screen">
      <div className="hidden h-full md:flex">
        <LibrarySidebar
          nav={nav}
          facets={facets}
          queueCounts={{
            active: (jobsQuery.data ?? []).filter(job =>
              ['queued', 'running', 'verifying'].includes(job.status)
            ).length,
            failed: (jobsQuery.data ?? []).filter(job => job.status === 'failed').length,
          }}
          onNavigate={next => {
            const nextParams = new URLSearchParams()
            if (next.type === 'collection') {
              nextParams.set('view', `collection:${next.id}`)
              nextParams.set('name', next.name)
            } else if (next.type !== 'all') {
              nextParams.set('view', next.type)
            }
            if (kind) nextParams.set('kind', kind)
            if (platform) nextParams.set('platform', platform)
            if (tag) nextParams.set('tag', tag)
            if (urlQuery) nextParams.set('q', urlQuery)
            if (sort !== 'new') nextParams.set('sort', sort)
            if (layout !== 'grid') nextParams.set('layout', layout)
            setSelected([])
            setParams(nextParams, { replace: true })
          }}
          onCreateCollection={async name => {
            await collectionMutation.mutateAsync(name)
          }}
        />
      </div>

      {navOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <button
            type="button"
            aria-label="关闭导航"
            onClick={() => setNavOpen(false)}
            className="absolute inset-0 bg-black/40"
          />
          <div className="bg-shell absolute inset-y-0 left-0 flex shadow-xl">
            <LibrarySidebar
              nav={nav}
              facets={facets}
              queueCounts={{
                active: (jobsQuery.data ?? []).filter(job =>
                  ['queued', 'running', 'verifying'].includes(job.status)
                ).length,
                failed: (jobsQuery.data ?? []).filter(job => job.status === 'failed').length,
              }}
              onNavigate={next => {
                setNavOpen(false)
                const nextParams = new URLSearchParams()
                if (next.type === 'collection') {
                  nextParams.set('view', `collection:${next.id}`)
                  nextParams.set('name', next.name)
                } else if (next.type !== 'all') {
                  nextParams.set('view', next.type)
                }
                setSelected([])
                setParams(nextParams, { replace: true })
              }}
              onCreateCollection={async name => {
                await collectionMutation.mutateAsync(name)
                setNavOpen(false)
              }}
            />
          </div>
        </div>
      )}

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="border-line flex items-center gap-2 border-b px-4 py-3 md:gap-3 md:px-8 md:py-4">
          <button
            type="button"
            onClick={() => setNavOpen(true)}
            aria-label="打开导航"
            className="lib-focus lib-tap text-ink-soft hover:bg-accent-soft grid h-11 w-11 shrink-0 place-items-center rounded-md md:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="text-muted flex min-w-0 flex-1 items-center gap-2.5">
            <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
            <input
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="搜索标题、正文、笔记…"
              aria-label="搜索收藏"
              className="lib-focus text-ink placeholder:text-muted w-full max-w-[520px] bg-transparent text-[13px]"
            />
          </div>
          <button
            type="button"
            onClick={() => {
              setSelectionMode(value => !value)
              setSelected([])
            }}
            aria-pressed={selectionMode}
            className={`lib-focus lib-tap inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border px-3 py-2 text-[12px] ${
              selectionMode
                ? 'border-accent bg-accent-soft text-accent'
                : 'border-line bg-paper text-ink-soft'
            }`}
          >
            {selectionMode ? <SquareX className="h-4 w-4" /> : <CheckSquare className="h-4 w-4" />}
            批量整理
          </button>
          <button
            type="button"
            onClick={() => setCollectOpen(true)}
            className="lib-focus lib-tap bg-accent hover:bg-accent-strong inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] px-3.5 py-2 text-[12px] font-medium text-white"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            收集内容
          </button>
        </header>

        {selectionMode && (
          <div className="border-line bg-accent-soft flex flex-wrap items-center gap-2 border-b px-8 py-2.5 text-[12px]">
            <span className="text-ink-soft">已选择 {selected.length} 条</span>
            <div className="w-[180px]">
              <LibrarySelect
                ariaLabel="加入收藏夹"
                variant="filter"
                value=""
                placeholder="加入收藏夹…"
                options={folderOptions}
                onChange={value => {
                  if (!selected.length) {
                    toast.error('请先选择内容')
                    return
                  }
                  bulkMutation.mutate({ action: 'add_collection', collectionId: value })
                }}
              />
            </div>
            <button
              type="button"
              disabled={!selected.length}
              onClick={() => bulkMutation.mutate({ action: 'later' })}
              className="lib-focus border-line bg-paper rounded-md border px-2.5 py-1.5 disabled:opacity-50"
            >
              稍后看
            </button>
            <button
              type="button"
              disabled={!selected.length}
              onClick={() => bulkMutation.mutate({ action: 'trash' })}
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
              退出
            </button>
          </div>
        )}

        <div ref={scrollRef} className="lib-scroll flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[1500px] px-8 py-7">
            <section className="mb-6">
              <span className="text-accent text-[11px] font-semibold tracking-[2px]">
                A PLACE FOR WHAT MATTERS
              </span>
              <h1 className="text-ink mt-1.5 text-[30px] font-semibold tracking-[-0.5px]">
                {activeTitle}
              </h1>
              <p className="text-muted mt-1 text-[13px]">{activeHint}</p>
            </section>

            {!online && (
              <div
                role="status"
                className="mb-4 rounded-[var(--radius-control)] border border-[#e2d3c4] bg-[#f7f1e8] px-3 py-2 text-[11px] text-[#8a6d4b]"
              >
                当前处于离线状态，显示的是上次加载的缓存内容；恢复网络后会自动刷新。
              </div>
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
                      const percent = item.duration_seconds
                        ? Math.min(
                            100,
                            ((item.position_seconds ?? 0) / item.duration_seconds) * 100
                          )
                        : 0
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => navigate(`/items/${item.id}`)}
                          className="lib-focus border-line bg-paper hover:border-line-strong flex items-center gap-4 rounded-[var(--radius-card)] border p-3 text-left"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="text-accent block text-[10px]">
                              {item.kind === 'video' ? '继续观看' : '继续阅读'}
                            </span>
                            <span className="text-ink mt-0.5 block truncate text-[13px] font-medium">
                              {item.title}
                            </span>
                            <span className="bg-line mt-1.5 block h-[3px] w-full max-w-[180px] overflow-hidden rounded">
                              <span
                                className="bg-accent block h-full"
                                style={{ width: `${percent}%` }}
                              />
                            </span>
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
                      {items.length} 份内容
                    </span>
                  </h2>

                  <div className="lib-scroll flex w-full items-center gap-1.5 overflow-x-auto pb-1 md:w-auto md:flex-wrap md:overflow-visible">
                    <div className="flex gap-0.5" role="tablist" aria-label="内容类型">
                      {KIND_TABS.map(tab => (
                        <button
                          key={tab.value || 'all'}
                          type="button"
                          role="tab"
                          aria-selected={kind === tab.value}
                          onClick={() => updateParams({ kind: tab.value || null })}
                          className={`lib-focus lib-tap min-w-[44px] rounded-md px-3 py-1.5 text-[12px] transition-colors ${
                            kind === tab.value
                              ? 'bg-accent-soft text-accent font-semibold'
                              : 'text-muted hover:bg-[#eef1eb]'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    <LibrarySelect
                      variant="filter"
                      ariaLabel="来源"
                      value={platform || '__all__'}
                      onChange={value =>
                        updateParams({ platform: value === '__all__' ? null : value })
                      }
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

                    <div className="border-line flex rounded-md border p-0.5">
                      {(['grid', 'list'] as const).map(option => (
                        <button
                          key={option}
                          type="button"
                          onClick={() =>
                            updateParams({ layout: option === 'grid' ? null : option })
                          }
                          aria-pressed={layout === option}
                          aria-label={option === 'grid' ? '网格视图' : '列表视图'}
                          className={`lib-focus lib-tap-square grid h-6 w-7 place-items-center rounded ${
                            layout === option ? 'bg-paper text-accent shadow-sm' : 'text-muted'
                          }`}
                        >
                          {option === 'grid' ? (
                            <LayoutGrid className="h-3.5 w-3.5" />
                          ) : (
                            <List className="h-3.5 w-3.5" />
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {itemsQuery.isPending ? (
                  <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                    {[0, 1, 2].map(index => (
                      <div
                        key={index}
                        className="h-[300px] animate-pulse rounded-[var(--radius-card)] bg-[#eceee9]"
                      />
                    ))}
                  </div>
                ) : items.length === 0 ? (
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

      <CollectDialog
        open={collectOpen}
        onOpenChange={setCollectOpen}
        collections={collectionsQuery.data ?? []}
        defaultCollectionId={nav.type === 'collection' ? nav.id : ''}
        onCollected={itemId => navigate(`/items/${itemId}`)}
      />
    </div>
  )
}
