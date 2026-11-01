import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LayoutGrid, List, Loader2, Plus, Search } from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import LibrarySelect from '@/components/library/LibrarySelect'
import ContentCard from './components/ContentCard'
import CollectDialog from './components/CollectDialog'
import LibrarySidebar, { type LibraryNav } from './components/LibrarySidebar'
import { createCollection, getFacets, listCollections, listItems, updateItem } from '@/services/library'
import { queryKeys } from '@/lib/queryClient'
import { useViewPreferences } from '@/hooks/useViewPreferences'
import type { ContentItem, ItemKind } from '@/types/library'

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
    return { type: 'collection', id: view.slice('collection:'.length), name: params.get('name') ?? '收藏夹' }
  }
  if (view === 'later' || view === 'starred' || view === 'archived') return { type: view }
  return { type: 'all' }
}

export default function LibraryPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [params, setParams] = useSearchParams()

  const nav = navFromParams(params)
  const [search, setSearch] = useState(params.get('q') ?? '')
  const [debouncedSearch, setDebouncedSearch] = useState(search)
  const [kind, setKind] = useState<'' | ItemKind>((params.get('kind') as ItemKind) ?? '')
  const [platform, setPlatform] = useState(params.get('platform') ?? '')
  const [sort, setSort] = useState<'new' | 'old'>('new')
  const [layout, setLayout] = useState<'grid' | 'list'>('grid')
  const [collectOpen, setCollectOpen] = useState(false)
  const { preferences } = useViewPreferences()

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [search])

  const filters = useMemo(
    () => ({
      q: debouncedSearch,
      kind,
      platform,
      sort,
      later: nav.type === 'later' ? true : undefined,
      starred: nav.type === 'starred' ? true : undefined,
      archive_status: nav.type === 'archived' ? 'ready' : '',
      collection_id: nav.type === 'collection' ? nav.id : '',
      limit: 60,
    }),
    [debouncedSearch, kind, platform, sort, nav]
  )

  const itemsQuery = useQuery({
    queryKey: queryKeys.items(filters),
    queryFn: () => listItems(filters),
  })
  const facetsQuery = useQuery({ queryKey: queryKeys.facets(), queryFn: getFacets })
  const collectionsQuery = useQuery({ queryKey: queryKeys.collections(), queryFn: listCollections })

  const starMutation = useMutation({
    mutationFn: (item: ContentItem) => updateItem(item.id, { starred: !item.starred }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['library'] }),
  })

  const collectionMutation = useMutation({
    mutationFn: createCollection,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['library'] }),
  })

  function applyNav(next: LibraryNav) {
    const nextParams = new URLSearchParams()
    if (next.type === 'collection') {
      nextParams.set('view', `collection:${next.id}`)
      nextParams.set('name', next.name)
    } else if (next.type !== 'all') {
      nextParams.set('view', next.type)
    }
    setParams(nextParams, { replace: true })
  }

  const facets = facetsQuery.data
  const items = itemsQuery.data?.items ?? []
  const isEmptyLibrary = facets?.total === 0 && !debouncedSearch
  const activeTitle =
    nav.type === 'collection'
      ? nav.name
      : NAV_TITLES[nav.type]?.title ?? '我的收藏'
  const activeHint = nav.type === 'collection' ? '这个收藏夹里的内容。' : NAV_TITLES[nav.type]?.hint ?? ''

  const platformOptions = [
    { value: '__all__', label: '所有来源' },
    ...(facets?.platforms ?? []).map(p => ({
      value: p.platform,
      label: `${p.platform === 'web' ? '网页' : p.platform}（${p.count}）`,
    })),
  ]
  const sortOptions = [
    { value: 'new', label: '最近收藏' },
    { value: 'old', label: '最早收藏' },
  ]

  return (
    <div className="flex h-screen bg-canvas text-ink">
      <LibrarySidebar
        nav={nav}
        facets={facets}
        onNavigate={applyNav}
        onCreateCollection={async name => {
          await collectionMutation.mutateAsync(name)
        }}
      />

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b border-line px-8 py-4">
          <div className="flex min-w-0 flex-1 items-center gap-2.5 text-muted">
            <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="搜索标题、作者、标签…"
              aria-label="搜索收藏"
              className="lib-focus w-full max-w-[520px] bg-transparent text-[13px] text-ink placeholder:text-muted"
            />
          </div>
          <button
            type="button"
            onClick={() => setCollectOpen(true)}
            className="lib-focus inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] bg-accent px-3.5 py-2 text-[12px] font-medium text-white hover:bg-accent-strong"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            收集内容
          </button>
        </header>

        <div className="lib-scroll flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[1500px] px-8 py-7">
            <section className="mb-6">
              <span className="text-[11px] font-semibold tracking-[2px] text-accent">
                A PLACE FOR WHAT MATTERS
              </span>
              <h1 className="mt-1.5 text-[30px] font-semibold tracking-[-0.5px] text-ink">{activeTitle}</h1>
              <p className="mt-1 text-[13px] text-muted">{activeHint}</p>
            </section>

            {isEmptyLibrary ? (
              <section className="rounded-[var(--radius-card)] border border-dashed border-line-strong bg-paper/60 px-6 py-16 text-center">
                <h2 className="text-[18px] font-semibold text-ink">收藏库还是空的</h2>
                <p className="mx-auto mt-2 max-w-[420px] text-[12px] leading-relaxed text-muted">
                  把你在各个平台看到的视频和文章收进来。本地归档与 AI 笔记都可以之后单独补做，
                  不会影响收藏本身。
                </p>
                <button
                  type="button"
                  onClick={() => setCollectOpen(true)}
                  className="lib-focus mt-6 inline-flex items-center gap-1.5 rounded-[var(--radius-control)] bg-accent px-4 py-2.5 text-[12px] font-medium text-white hover:bg-accent-strong"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  收集第一份内容
                </button>
              </section>
            ) : (
              <>
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <h2 className="flex items-baseline gap-2.5 text-[15px] font-semibold text-ink">
                    {nav.type === 'collection' ? '这个收藏夹' : '我的收藏'}
                    <span className="text-[11px] font-normal text-muted">
                      {itemsQuery.isFetching && <Loader2 className="mr-1 inline h-3 w-3 animate-spin" />}
                      {items.length} 份内容
                    </span>
                  </h2>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="flex gap-0.5 rounded-md bg-transparent" role="tablist" aria-label="内容类型">
                      {KIND_TABS.map(tab => (
                        <button
                          key={tab.value || 'all'}
                          type="button"
                          role="tab"
                          aria-selected={kind === tab.value}
                          onClick={() => setKind(tab.value)}
                          className={`lib-focus rounded-md px-3 py-1.5 text-[12px] transition-colors ${
                            kind === tab.value
                              ? 'bg-accent-soft font-semibold text-accent'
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
                      onChange={value => setPlatform(value === '__all__' ? '' : value)}
                      options={platformOptions}
                    />
                    <LibrarySelect
                      variant="filter"
                      ariaLabel="排序"
                      value={sort}
                      onChange={value => setSort(value as 'new' | 'old')}
                      options={sortOptions}
                    />

                    <div className="flex rounded-md border border-line p-0.5">
                      {(['grid', 'list'] as const).map(option => (
                        <button
                          key={option}
                          type="button"
                          onClick={() => setLayout(option)}
                          aria-pressed={layout === option}
                          aria-label={option === 'grid' ? '网格视图' : '列表视图'}
                          className={`lib-focus grid h-6 w-7 place-items-center rounded ${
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
                      <div key={index} className="h-[300px] animate-pulse rounded-[var(--radius-card)] bg-[#eceee9]" />
                    ))}
                  </div>
                ) : items.length === 0 ? (
                  <div className="rounded-[var(--radius-card)] border border-dashed border-line bg-paper px-6 py-14 text-center">
                    <p className="text-[14px] font-medium text-ink">没有匹配的内容</p>
                    <p className="mt-1.5 text-[12px] text-muted">试试其他关键词，或换一个筛选条件。</p>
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
                        onToggleStar={target => starMutation.mutate(target)}
                      />
                    ))}
                  </div>
                )}

                {itemsQuery.data?.next_cursor && (
                  <div className="mt-6 text-center">
                    <button
                      type="button"
                      onClick={() => itemsQuery.refetch()}
                      className="lib-focus rounded-[var(--radius-control)] border border-line bg-paper px-4 py-2 text-[12px] text-ink-soft hover:bg-accent-soft"
                    >
                      更新列表
                    </button>
                  </div>
                )}
              </>
            )}

            <footer className="mt-10 flex flex-wrap justify-between gap-3 text-[10px] text-muted">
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
