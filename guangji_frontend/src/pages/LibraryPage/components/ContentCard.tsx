import { Link } from 'react-router-dom'
import { Check, Star } from 'lucide-react'
import type { ContentItem } from '@/types/library'
import CoverArt from './CoverArt'
import { apiUrl } from '@/lib/apiUrl'
import { ArchiveBadge, NoteBadge } from './StatusBadge'

function formatDuration(item: ContentItem): string {
  if (item.kind === 'video' && item.duration_seconds) {
    const total = Math.floor(item.duration_seconds)
    const h = Math.floor(total / 3600)
    const m = Math.floor((total % 3600) / 60)
    const s = total % 60
    return h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${m}:${String(s).padStart(2, '0')}`
  }
  if (item.reading_seconds) return `${Math.max(1, Math.round(item.reading_seconds / 60))} 分钟阅读`
  return item.kind === 'video' ? '时长未知' : '阅读时长未知'
}

const PLATFORM_LABEL: Record<string, string> = {
  bilibili: 'Bilibili',
  youtube: 'YouTube',
  douyin: '抖音',
  kuaishou: '快手',
  wechat: '公众号',
  xiaohongshu: '小红书',
  web: '网页',
}

interface ContentCardProps {
  item: ContentItem
  view: 'grid' | 'list'
  from: string
  onToggleStar: (item: ContentItem) => void
  selectable?: boolean
  selected?: boolean
  onSelect?: (id: string) => void
}

export default function ContentCard({
  item,
  view,
  from,
  onToggleStar,
  selectable = false,
  selected = false,
  onSelect,
}: ContentCardProps) {
  const isList = view === 'list'

  return (
    <article
      data-item-id={item.id}
      className={`group bg-paper hover:border-line-strong relative min-w-0 overflow-hidden rounded-[var(--radius-card)] border transition-colors ${
        selected ? 'border-accent ring-accent/30 ring-1' : 'border-line'
      } ${isList ? 'flex min-h-[150px]' : ''}`}
    >
      {selectable && (
        <button
          type="button"
          onClick={() => onSelect?.(item.id)}
          aria-pressed={selected}
          aria-label={selected ? `取消选择：${item.title}` : `选择：${item.title}`}
          className={`lib-focus lib-tap-square absolute top-2.5 left-2.5 z-10 grid h-8 w-8 place-items-center rounded-md border ${
            selected
              ? 'border-accent bg-accent text-white'
              : 'border-line bg-white/90 text-transparent'
          }`}
        >
          <Check className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        onClick={() => onToggleStar(item)}
        aria-pressed={item.starred}
        aria-label={item.starred ? `取消星标：${item.title}` : `加入星标：${item.title}`}
        className={`lib-focus lib-tap-square absolute top-2.5 right-2.5 z-10 grid h-9 w-9 place-items-center rounded-md bg-white/85 ${
          item.starred ? 'text-[#b28d43]' : 'text-muted hover:text-ink'
        }`}
      >
        <Star className={`h-4 w-4 ${item.starred ? 'fill-[#e4c17e]' : ''}`} />
      </button>

      <Link
        to={`/items/${item.id}`}
        state={{ from }}
        onClick={event => {
          // In selection mode the whole card is the checkbox: clicking the cover
          // or the title must not navigate away mid-selection.
          if (selectable) {
            event.preventDefault()
            onSelect?.(item.id)
            return
          }
        }}
        aria-label={selectable ? `${selected ? '取消选择' : '选择'}：${item.title}` : undefined}
        className="lib-focus block focus-visible:rounded-[var(--radius-card)]"
      >
        <div className={isList ? 'flex w-full' : ''}>
          <div
            className={`bg-line relative overflow-hidden ${
              isList ? 'w-[96px] shrink-0 sm:w-[180px]' : 'lib-cover w-full'
            }`}
          >
            {item.cover_asset_id ? (
              <img
                src={apiUrl(`/api/library/assets/${item.cover_asset_id}`)}
                alt=""
                loading="lazy"
                className="h-full w-full object-cover"
              />
            ) : (
              <CoverArt seed={item.id} title={item.title} kind={item.kind} />
            )}
            <span className="text-ink-soft absolute top-2.5 left-2.5 rounded bg-white/90 px-1.5 py-0.5 text-[10px]">
              {PLATFORM_LABEL[item.platform] ?? item.platform ?? '链接'}
            </span>
            <span className="absolute right-2.5 bottom-2.5 rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white tabular-nums">
              {formatDuration(item)}
            </span>
          </div>

          <div className={`min-w-0 flex-1 px-4 pt-4 pb-3 ${isList ? 'pr-12' : ''}`}>
            <h3 className="text-ink line-clamp-2 min-h-[44px] pr-8 text-[14px] leading-relaxed font-semibold">
              {item.title}
            </h3>
            <div className="text-muted mt-1.5 flex items-center gap-1.5 text-[11px]">
              <span className="truncate">{item.author || '未知作者'}</span>
              {item.collections.length > 0 && (
                <>
                  <span>·</span>
                  <span className="truncate">{item.collections.map(c => c.name).join('、')}</span>
                </>
              )}
            </div>

            {item.search_match && (
              <p className="text-ink-soft mt-2 line-clamp-3 text-xs leading-relaxed [overflow-wrap:anywhere]">
                <span className="text-accent font-medium">{item.search_match.source} · </span>
                {item.search_match.before}
                <mark className="bg-accent-soft text-accent font-semibold">{item.search_match.text}</mark>
                {item.search_match.after}
              </p>
            )}
            {item.excerpt && (
              <p
                className={`text-muted mt-1.5 text-[11px] leading-relaxed ${isList ? 'line-clamp-2' : 'line-clamp-1'}`}
              >
                {item.excerpt}
              </p>
            )}

            {item.tags.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {item.tags.slice(0, 4).map(tag => (
                  <span
                    key={tag}
                    className="rounded bg-[#f1f4ee] px-1.5 py-0.5 text-[10px] text-[#6b7a6b]"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            )}

            <div className="border-line mt-3 flex flex-wrap items-center gap-3 border-t pt-2.5">
              <ArchiveBadge status={item.archive_status} />
              <NoteBadge status={item.note_status} />
            </div>
          </div>
        </div>
      </Link>
    </article>
  )
}
