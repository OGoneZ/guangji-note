import { useState } from 'react'
import { Archive, Clock, FolderPlus, Grid2x2, ListChecks, Settings, Star, Trash2 } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import type { LibraryFacets } from '@/types/library'

export type LibraryNav =
  | { type: 'all' | 'later' | 'starred' | 'archived' }
  | { type: 'collection'; id: string; name: string }

interface LibrarySidebarProps {
  nav: LibraryNav
  facets?: LibraryFacets
  queueCounts?: { active: number; failed: number }
  onNavigate: (nav: LibraryNav) => void
  onCreateCollection: (name: string) => Promise<void>
}

const NAV_ITEMS = [
  { type: 'all', label: '全部收藏', icon: Grid2x2, count: (f: LibraryFacets) => f.total },
  { type: 'later', label: '稍后看', icon: Clock, count: (f: LibraryFacets) => f.later },
  { type: 'starred', label: '星标收藏', icon: Star, count: (f: LibraryFacets) => f.starred },
  { type: 'archived', label: '本地归档', icon: Archive, count: (f: LibraryFacets) => f.archived },
] as const

export default function LibrarySidebar({
  nav,
  facets,
  queueCounts,
  onNavigate,
  onCreateCollection,
}: LibrarySidebarProps) {
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState('')

  async function submit() {
    const value = name.trim()
    if (!value) {
      setError('请输入收藏夹名称')
      return
    }
    try {
      await onCreateCollection(value)
      setName('')
      setCreating(false)
      setError('')
    } catch (e) {
      const message = (e as { msg?: string })?.msg ?? '创建失败，请稍后再试'
      setError(message)
    }
  }

  return (
    <aside className="flex h-full w-[220px] shrink-0 flex-col border-r border-line bg-shell px-3 py-6">
      <div className="flex items-center gap-2.5 px-2 pb-7">
        <span className="grid h-10 w-9 place-items-center rounded-[10px] bg-ink font-display text-[22px] text-[#eaf1e5]">
          记
        </span>
        <div className="leading-tight">
          <div className="text-[20px] font-semibold tracking-[2px] text-ink">广记</div>
          <div className="text-[10px] tracking-[1px] text-muted">YOUR LIBRARY</div>
        </div>
      </div>

      <nav className="flex flex-col gap-0.5" aria-label="收藏导航">
        {NAV_ITEMS.map(entry => {
          const active = nav.type === entry.type
          const Icon = entry.icon
          return (
            <button
              key={entry.type}
              type="button"
              onClick={() => onNavigate({ type: entry.type } as LibraryNav)}
              aria-current={active ? 'page' : undefined}
              className={`lib-focus lib-tap flex min-h-[42px] items-center gap-3 rounded-lg px-3 text-left text-[13px] transition-colors ${
                active ? 'bg-[#dde7dd] font-semibold text-[#28543f]' : 'text-[#5f6b62] hover:bg-[#e2e8df]'
              }`}
            >
              <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
              <span>{entry.label}</span>
              <span className="ml-auto text-[11px] tabular-nums text-muted">
                {facets ? entry.count(facets) : ''}
              </span>
            </button>
          )
        })}
      </nav>

      <div className="mt-7 flex items-center justify-between px-3 pb-2">
        <span className="text-[11px] tracking-[1px] text-muted">我的收藏夹</span>
        <button
          type="button"
          onClick={() => setCreating(v => !v)}
          aria-expanded={creating}
          aria-label="新建收藏夹"
          className="lib-focus grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-[#e2e8df] hover:text-ink"
        >
          <FolderPlus className="h-4 w-4" />
        </button>
      </div>

      {creating && (
        <div className="mb-2 px-2">
          <input
            autoFocus
            value={name}
            onChange={e => {
              setName(e.target.value)
              setError('')
            }}
            onKeyDown={e => {
              if (e.key === 'Enter') void submit()
              if (e.key === 'Escape') setCreating(false)
            }}
            maxLength={80}
            placeholder="收藏夹名称"
            aria-label="收藏夹名称"
            aria-invalid={Boolean(error)}
            className="lib-focus w-full rounded-[7px] border border-line bg-white px-2.5 py-2 text-[12px]"
          />
          {error && <p className="mt-1 text-[11px] text-warn">{error}</p>}
          <div className="mt-1.5 flex gap-1.5">
            <button
              type="button"
              onClick={() => void submit()}
              className="lib-focus flex-1 rounded-md bg-accent px-2 py-1.5 text-[11px] font-medium text-white hover:bg-accent-strong"
            >
              创建
            </button>
            <button
              type="button"
              onClick={() => setCreating(false)}
              className="lib-focus rounded-md border border-line px-2 py-1.5 text-[11px] text-muted"
            >
              取消
            </button>
          </div>
        </div>
      )}

      <nav className="lib-scroll flex min-h-0 flex-col gap-0.5 overflow-y-auto" aria-label="收藏夹">
        {(facets?.collections ?? []).map(collection => {
          const active = nav.type === 'collection' && nav.id === collection.id
          return (
            <button
              key={collection.id}
              type="button"
              onClick={() =>
                onNavigate({ type: 'collection', id: collection.id, name: collection.name })
              }
              aria-current={active ? 'page' : undefined}
              className={`lib-focus lib-tap flex min-h-[38px] items-center gap-3 rounded-lg px-3 text-left text-[12px] transition-colors ${
                active ? 'bg-[#dde7dd] font-semibold text-[#28543f]' : 'text-[#5f6b62] hover:bg-[#e2e8df]'
              }`}
            >
              <span className="truncate">{collection.name}</span>
              <span className="ml-auto text-[11px] tabular-nums text-muted">{collection.count}</span>
            </button>
          )
        })}
        {facets && facets.collections.length === 0 && (
          <p className="px-3 py-2 text-[11px] leading-relaxed text-muted">
            还没有收藏夹。新建一个，把内容按主题收好。
          </p>
        )}
      </nav>

      <div className="mt-auto pt-6">
        <button
          type="button"
          onClick={() => navigate('/queue')}
          className="lib-focus lib-tap flex min-h-[40px] w-full items-center gap-3 rounded-lg px-3 text-[12px] text-[#5f6b62] hover:bg-[#e2e8df]"
        >
          <ListChecks className="h-4 w-4" aria-hidden="true" />
          处理队列
          {queueCounts && (queueCounts.active > 0 || queueCounts.failed > 0) && (
            <span
              className={`ml-auto rounded px-1.5 py-0.5 text-[10px] ${
                queueCounts.failed > 0 ? 'bg-[#f7ece6] text-warn' : 'bg-accent-soft text-accent'
              }`}
            >
              {queueCounts.active + queueCounts.failed}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => navigate('/trash')}
          className="lib-focus lib-tap flex min-h-[40px] w-full items-center gap-3 rounded-lg px-3 text-[12px] text-[#5f6b62] hover:bg-[#e2e8df]"
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
          回收站
          {facets && facets.trashed > 0 && (
            <span className="ml-auto rounded bg-[#eef1eb] px-1.5 py-0.5 text-[10px] text-muted">
              {facets.trashed}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => navigate('/settings')}
          className="lib-focus lib-tap flex min-h-[40px] w-full items-center gap-3 rounded-lg px-3 text-[12px] text-[#5f6b62] hover:bg-[#e2e8df]"
        >
          <Settings className="h-4 w-4" aria-hidden="true" />
          设置与存储
        </button>
      </div>
    </aside>
  )
}
