import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, ArrowLeft, ExternalLink, Loader2, Star, Trash2 } from 'lucide-react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import CoverArt from '@/pages/LibraryPage/components/CoverArt'
import VideoWorkspace, { type LibraryAsset } from './components/VideoWorkspace'
import ArticleReader from './components/ArticleReader'
import InsightPanel from './components/InsightPanel'
import { useViewPreferences } from '@/hooks/useViewPreferences'
import { ArchiveBadge, NoteBadge } from '@/pages/LibraryPage/components/StatusBadge'
import {
  archiveItem,
  getArticle,
  getItem,
  listItemAssets,
  listNotes,
  savePersonalNote,
  trashItem,
  updateItem,
} from '@/services/library'
import { queryKeys } from '@/lib/queryClient'
import { apiUrl } from '@/lib/apiUrl'

const ARCHIVE_HINT: Record<string, string> = {
  none: '这份内容目前只保存了链接。原链接一旦失效，内容将无法再获取。',
  queued: '已进入归档队列，等待处理。收藏和笔记不受影响。',
  running: '正在下载原始内容，完成后会校验完整性与可播放性。',
  verifying: '正在校验归档文件，通过后才会标记为已归档。',
  ready: '完整副本已保存在本地存储，不依赖原平台。',
  failed: '归档没有完成，收藏与笔记仍然保留。',
  canceled: '归档已取消。可以稍后重新发起。',
  missing: '记录显示已归档，但本地文件当前不可访问。',
}

// 页面状态比「归档失败」精确得多：微信的失败页也是 HTTP 200，
// 只有把这些状态显示出来，用户才知道该重试还是该放弃。
const SOURCE_STATUS_HINT: Record<string, string> = {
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
  const queryClient = useQueryClient()
  const [tagDraft, setTagDraft] = useState('')
  const [note, setNote] = useState('')
  const [noteLoaded, setNoteLoaded] = useState(false)
  const [focus, setFocus] = useState(false)
  const seekRef = useRef<((seconds: number) => void) | null>(null)
  const registerSeek = useCallback((seek: (seconds: number) => void) => {
    seekRef.current = seek
  }, [])
  const seekTo = useCallback((seconds: number) => {
    seekRef.current?.(seconds)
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
      return pending(archive_status) || pending(transcript_status) || pending(note_status) || archive_status === 'verifying'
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

  const { preferences } = useViewPreferences()
  const articleQuery = useQuery({
    queryKey: ['library', 'article', id],
    queryFn: () => getArticle(id),
    enabled: Boolean(id) && itemQuery.data?.kind === 'article' && itemQuery.data?.archive_status === 'ready',
    retry: false,
  })

  useEffect(() => {
    if (itemQuery.data && !noteLoaded) {
      setNote(itemQuery.data.personal_note.content)
      setNoteLoaded(true)
    }
  }, [itemQuery.data, noteLoaded])

  const patch = useMutation({
    mutationFn: (payload: Parameters<typeof updateItem>[1]) => updateItem(id, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['library'] })
    },
  })

  const saveNote = useMutation({
    mutationFn: () => savePersonalNote(id, note),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['library'] })
      toast.success('想法已保存')
    },
  })

  const remove = useMutation({
    mutationFn: () => trashItem(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['library'] })
      toast.success('已移入回收站')
      navigate('/')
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

  if (itemQuery.isPending) {
    return (
      <div className="grid h-full place-items-center bg-canvas text-muted">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    )
  }

  if (itemQuery.isError || !itemQuery.data) {
    return (
      <div className="grid h-full place-items-center bg-canvas">
        <div className="text-center">
          <p className="text-[15px] font-medium text-ink">这份收藏不存在</p>
          <Link to="/" className="lib-focus mt-3 inline-block text-[12px] text-accent underline">
            返回收藏库
          </Link>
        </div>
      </div>
    )
  }

  const item = itemQuery.data

  return (
    <div className="lib-scroll h-screen overflow-y-auto bg-canvas text-ink">
      <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-line bg-canvas/95 px-6 py-3 backdrop-blur">
        {!focus && (
        <button
          type="button"
          onClick={() => {
            // Return to the exact list view the user came from (filters + scroll).
            const back = sessionStorage.getItem('guangji.library.back')
            if (back && back.startsWith('/')) {
              // Mark the card so the list can restore keyboard focus.
              const url = new URL(back, window.location.origin)
              url.searchParams.set('focus', item.id)
              navigate(`${url.pathname}${url.search}`)
            } else {
              navigate(`/?focus=${item.id}`)
            }
          }}
          className="lib-focus inline-flex items-center gap-2 rounded-md px-2 py-1.5 text-[12px] text-ink-soft hover:bg-accent-soft"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          返回收藏库
        </button>
        )}
        <div className={`ml-auto flex items-center gap-1.5 ${focus ? 'hidden' : ''}`}>
          <button
            type="button"
            onClick={() => patch.mutate({ later: !item.later })}
            aria-pressed={item.later}
            className="lib-focus rounded-[var(--radius-control)] border border-line bg-paper px-3 py-1.5 text-[12px] text-ink-soft hover:bg-accent-soft"
          >
            {item.later ? '移出稍后看' : '稍后看'}
          </button>
          <button
            type="button"
            onClick={() => patch.mutate({ starred: !item.starred })}
            aria-pressed={item.starred}
            className="lib-focus inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-paper px-3 py-1.5 text-[12px] text-ink-soft hover:bg-accent-soft"
          >
            <Star className={`h-3.5 w-3.5 ${item.starred ? 'fill-[#e4c17e] text-[#b28d43]' : ''}`} />
            {item.starred ? '已星标' : '星标'}
          </button>
          <button
            type="button"
            onClick={() => setFocus(value => !value)}
            aria-pressed={focus}
            className="lib-focus rounded-[var(--radius-control)] border border-line bg-paper px-3 py-1.5 text-[12px] text-ink-soft hover:bg-accent-soft"
          >
            专注模式
          </button>
          <button
            type="button"
            onClick={() => remove.mutate()}
            className="lib-focus inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-paper px-3 py-1.5 text-[12px] text-ink-soft hover:bg-[#f7ece6] hover:text-warn"
          >
            <Trash2 className="h-3.5 w-3.5" />
            移入回收站
          </button>
        </div>
        {focus && (
          <button
            type="button"
            onClick={() => setFocus(false)}
            className="lib-focus ml-auto rounded-[var(--radius-control)] border border-line bg-paper px-3 py-1.5 text-[12px] text-ink-soft hover:bg-accent-soft"
          >
            退出专注（Esc）
          </button>
        )}
      </header>

      <div
        className={
          focus
            ? 'mx-auto w-full max-w-[1280px] px-6 py-5'
            : 'mx-auto grid w-full max-w-[1280px] gap-8 px-6 py-7 lg:grid-cols-[minmax(0,1fr)_340px]'
        }
      >
        <main className="min-w-0">
          {item.kind === 'video' ? (
            <VideoWorkspace
              item={item}
              assets={(assetsQuery.data ?? []) as LibraryAsset[]}
              focus={focus}
              onToggleFocus={() => setFocus(value => !value)}
              onRegisterSeek={registerSeek}
            />
          ) : articleQuery.data ? (
            <ArticleReader
              item={item}
              article={articleQuery.data}
              readingSize={preferences.readingSize}
              focus={focus}
            />
          ) : item.archive_status === 'ready' ? (
            <div className="lib-cover overflow-hidden rounded-[var(--radius-card)] border border-line bg-paper">
              <CoverArt seed={item.id} title={item.title} kind={item.kind} />
            </div>
          ) : (
            <div className="rounded-[var(--radius-card)] border border-dashed border-line-strong bg-paper px-6 py-12 text-center">
              <p className="text-[15px] font-medium text-ink">
                {item.archive_status === 'failed'
                  ? '这篇文章没有保存成功'
                  : item.archive_status === 'missing'
                    ? '本地正文文件缺失'
                    : '这篇文章目前只有链接'}
              </p>
              <p className="mx-auto mt-2 max-w-[420px] text-[12px] leading-relaxed text-muted">
                {item.kind === 'link'
                  ? '这条收藏只保存了链接，没有可自动抓取的正文。你仍然可以保留它，稍后自己阅读。'
                  : item.archive_status === 'failed'
                    ? SOURCE_STATUS_HINT[item.source_status] ??
                      '可能是原页面需要登录、已下架，或是动态页面。收藏和笔记都还在，可以稍后重试。'
                    : '正文快照尚未生成。原链接失效后，这篇文章将无法再读到内容。'}
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                {item.kind !== 'link' && (
                  <button
                    type="button"
                    onClick={() => archive.mutate()}
                    disabled={archive.isPending}
                    className="lib-focus inline-flex items-center gap-1.5 rounded-[var(--radius-control)] bg-accent px-3.5 py-2 text-[12px] font-medium text-white hover:bg-accent-strong disabled:opacity-60"
                  >
                    <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                    {archive.isPending ? '正在排队…' : item.archive_status === 'failed' ? '重试归档' : '归档正文'}
                  </button>
                )}
                {item.source_url && (
                  <a
                    href={item.source_url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="lib-focus inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-line px-3.5 py-2 text-[12px] text-ink-soft hover:bg-accent-soft"
                  >
                    打开原链接
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
              </div>
            </div>
          )}

          {!focus && (
            <>
              <span className="mt-6 block text-[11px] font-semibold tracking-[2px] text-accent">
                {item.platform === 'web' ? '网页' : item.platform.toUpperCase()} ·{' '}
                {item.kind === 'video' ? '视频收藏' : item.kind === 'article' ? '文章收藏' : '链接收藏'}
              </span>
              <h1 className="mt-2 text-[26px] font-semibold leading-snug tracking-[-0.4px] text-ink">
                {item.title}
              </h1>
              <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-muted">
                <span>{item.author || '未知作者'}</span>
                <span>收藏于 {item.created_at.slice(0, 10)}</span>
                {item.collections.map(collection => (
                  <span key={collection.id}>{collection.name}</span>
                ))}
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-1.5">
                {item.tags.map(tag => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded bg-[#f1f4ee] px-2 py-0.5 text-[10px] text-[#6b7a6b]"
                  >
                    {tag}
                    <button
                      type="button"
                      aria-label={`移除标签 ${tag}`}
                      onClick={() => patch.mutate({ tags: item.tags.filter(value => value !== tag) })}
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
                    className="lib-focus w-[92px] rounded border border-dashed border-line bg-transparent px-1.5 py-0.5 text-[10px] text-ink placeholder:text-muted"
                  />
                </form>
              </div>
            </>
          )}

          {!focus && (
          <section className="mt-7 border-y border-line py-4">
            <div className="flex flex-wrap items-center gap-4">
              <ArchiveBadge status={item.archive_status} />
              <NoteBadge status={item.note_status} />
              {item.source_url && (
                <a
                  href={item.source_url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="lib-focus ml-auto inline-flex items-center gap-1.5 text-[11px] text-accent hover:underline"
                >
                  打开原链接
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              )}
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-muted">
              {ARCHIVE_HINT[item.archive_status] ?? ARCHIVE_HINT.none}
            </p>
            {['none', 'failed', 'canceled', 'missing'].includes(item.archive_status) &&
              (item.kind === 'video' || item.kind === 'article') && (
                <button
                  type="button"
                  onClick={() => archive.mutate()}
                  disabled={archive.isPending}
                  className="lib-focus mt-3 inline-flex items-center gap-1.5 rounded-[var(--radius-control)] bg-accent px-3 py-1.5 text-[12px] font-medium text-white hover:bg-accent-strong disabled:opacity-60"
                >
                  <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                  {archive.isPending ? '正在排队…' : '归档到本地'}
                </button>
              )}

            {!focus && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px]">
              <span className="text-muted">导出</span>
              {[
                { kind: 'note', label: '笔记', ready: hasNote },
                { kind: 'transcript', label: '逐字稿', ready: item.transcript_status === 'ready' },
                { kind: 'subtitles', label: '字幕', ready: item.transcript_status === 'ready' },
              ].map(entry =>
                entry.ready ? (
                  <a
                    key={entry.kind}
                    href={apiUrl(`/api/library/items/${item.id}/export/${entry.kind}`)}
                    className="lib-focus rounded border border-line bg-paper px-2 py-1 text-ink-soft hover:bg-accent-soft"
                  >
                    {entry.label}
                  </a>
                ) : (
                  <span
                    key={entry.kind}
                    title="还没有可导出的内容"
                    className="cursor-not-allowed rounded border border-dashed border-line px-2 py-1 text-muted/60"
                  >
                    {entry.label}
                  </span>
                )
              )}
              {item.archive_status === 'ready' ? (
                <a
                  href={apiUrl(`/api/library/items/${item.id}/export-package.zip`)}
                  className="lib-focus rounded border border-line bg-paper px-2 py-1 text-ink-soft hover:bg-accent-soft"
                >
                  归档包 .zip
                </a>
              ) : (
                <span className="cursor-not-allowed rounded border border-dashed border-line px-2 py-1 text-muted/60">
                  归档包 .zip
                </span>
              )}
            </div>
            )}
          </section>
          )}

          {item.kind === 'video' && item.archive_status !== 'ready' && (
            <p className="mt-6 rounded-md bg-[#f0f4ec] px-4 py-3 text-[11px] leading-relaxed text-[#6f7d6a]">
              本地播放会在完整归档通过校验后开放。在此之前这里不会显示一个无法播放的播放器。
            </p>
          )}
        </main>

        <aside className={focus ? 'hidden' : 'min-w-0'}>
          <div className="mb-6 max-h-[520px] rounded-[var(--radius-card)] border border-line bg-paper p-4">
            <InsightPanel
              item={item}
              onSeek={seekTo}
              onJumpBlock={blockId =>
                window.dispatchEvent(
                  new CustomEvent('library:jump-block', { detail: { blockId } })
                )
              }
            />
          </div>
          <label htmlFor="personal-note" className="mb-1.5 block text-[12px] font-medium text-ink">
            自己的想法
          </label>
          <textarea
            id="personal-note"
            value={note}
            onChange={e => setNote(e.target.value)}
            placeholder="哪一句触动了你？把自己的理解留在这里。"
            className="lib-scroll min-h-[160px] w-full resize-y rounded-[var(--radius-control)] border border-line bg-paper p-3 text-[13px] leading-relaxed text-ink placeholder:text-[#a5b0a3]"
          />
          <button
            type="button"
            onClick={() => saveNote.mutate()}
            disabled={saveNote.isPending}
            className="lib-focus mt-2 w-full rounded-[var(--radius-control)] bg-accent px-3 py-2 text-[12px] font-medium text-white hover:bg-accent-strong disabled:opacity-60"
          >
            {saveNote.isPending ? '保存中…' : '保存想法'}
          </button>
        </aside>
      </div>
    </div>
  )
}
