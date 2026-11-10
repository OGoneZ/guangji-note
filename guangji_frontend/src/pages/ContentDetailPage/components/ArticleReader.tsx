import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Highlighter } from 'lucide-react'
import toast from 'react-hot-toast'
import type { ArticleBlock, ArticleSnapshot, ContentItemDetail } from '@/types/library'
import type { Annotation } from '@/types/library'
import { addAnnotation, listAnnotations, removeAnnotation, saveProgress } from '@/services/library'
import { apiUrl } from '@/lib/apiUrl'

interface ArticleReaderProps {
  item: ContentItemDetail
  article: ArticleSnapshot
  readingSize: 'normal' | 'large'
  focus: boolean
}

interface ReadingAnchor {
  block?: string
  section?: string
  label?: string
  percent?: number
  offset?: number
}

const SAVE_THROTTLE_MS = 1200

function blockStyle(block: ArticleBlock, readingSize: 'normal' | 'large') {
  const bodySize = readingSize === 'large' ? '20px' : '17px'
  switch (block.type) {
    case 'heading':
      return {
        fontWeight: 600,
        fontSize: block.level === 2 ? '22px' : '18px',
        marginTop: block.level === 2 ? '36px' : '26px',
        marginBottom: '10px',
        scrollMarginTop: '80px',
      }
    case 'quote':
      return {
        fontFamily: 'var(--font-display)',
        fontSize: readingSize === 'large' ? '21px' : '18px',
        lineHeight: 1.85,
        color: '#375a48',
        background: '#f0f5ed',
        borderRadius: '8px',
        padding: '16px 18px',
        margin: '20px 0',
      }
    case 'code':
      return {
        fontFamily: 'ui-monospace, SFMono-Regular, monospace',
        fontSize: '13px',
        background: '#f4f6f1',
        borderRadius: '8px',
        padding: '14px',
        overflowX: 'auto' as const,
        whiteSpace: 'pre-wrap' as const,
        margin: '18px 0',
      }
    default:
      return {
        fontFamily: 'var(--font-display)',
        fontSize: bodySize,
        lineHeight: 2.05,
        color: '#47564c',
        margin: '0 0 18px',
      }
  }
}

export default function ArticleReader({ item, article, readingSize, focus }: ArticleReaderProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [marking, setMarking] = useState(false)
  const [tocOpen, setTocOpen] = useState(false)
  const restoringRef = useRef(false)
  const lastSavedRef = useRef<string>('')

  // The app scrolls inside a page panel (#root is overflow:hidden), so the
  // reader must listen on that container instead of window.
  const getScroller = useCallback((): HTMLElement | null => {
    let node = containerRef.current?.parentElement ?? null
    while (node) {
      const style = window.getComputedStyle(node)
      if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight)
        return node
      node = node.parentElement
    }
    return null
  }, [])

  const annotationsQuery = useQuery({
    queryKey: ['library', 'annotations', item.id],
    queryFn: () => listAnnotations(item.id),
    retry: false,
  })
  // Keep the highlight list in local state: refetching the whole list on every
  // toggle replaces DOM nodes mid-interaction and makes the list flicker.
  // Residual races (deferred to P5): a refetch already in flight can push a
  // stale list back through the effect below, and a failed delete re-appends
  // the row at the end rather than in place.
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  // Sync from the server only when the content actually differs. Replacing an
  // identical array on every refetch re-creates DOM nodes under the pointer.
  const annotationsSignature = (annotationsQuery.data ?? [])
    .map(entry => `${entry.id}:${entry.quote}`)
    .join('|')
  useEffect(() => {
    if (!annotationsQuery.data) return
    const local = annotations.map(entry => `${entry.id}:${entry.quote}`).join('|')
    if (local !== annotationsSignature) setAnnotations(annotationsQuery.data)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [annotationsSignature])

  const annotated = useMemo(
    () => new Map(annotations.map(entry => [entry.block_id, entry.id])),
    [annotations]
  )

  const annotationMutation = useMutation({
    mutationFn: async (block: ArticleBlock) => {
      const existing = annotated.get(block.id)
      if (existing) {
        await removeAnnotation(item.id, existing)
        return { removed: existing }
      }
      // Prefer the user's text selection; fall back to the whole block.
      const selection = window.getSelection()
      let start = 0
      let end = block.text.length
      let quote = block.text
      if (selection && !selection.isCollapsed && selection.toString().trim().length > 1) {
        const picked = selection.toString().trim()
        const at = block.text.indexOf(picked.slice(0, 30))
        if (at >= 0) {
          start = at
          end = at + picked.length
          quote = picked
        }
      }
      const created = await addAnnotation(item.id, {
        block_id: block.id,
        quote: quote.slice(0, 2000),
        char_start: start,
        char_end: end,
        context_before: block.text.slice(Math.max(0, start - 60), start),
        context_after: block.text.slice(end, end + 60),
      })
      return { created }
    },
    onSuccess: result => {
      if ('removed' in result) {
        setAnnotations(current => current.filter(entry => entry.id !== result.removed))
      } else if (result.created) {
        setAnnotations(current => [...current, result.created])
      }
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '标记失败，请稍后再试'),
  })

  useEffect(() => {
    const onJump = (event: Event) => {
      const detail = (event as CustomEvent<{ blockId: string }>).detail
      if (detail?.blockId) scrollToBlock(detail.blockId)
    }
    window.addEventListener('library:jump-block', onJump as EventListener)
    return () => window.removeEventListener('library:jump-block', onJump as EventListener)
  })

  function scrollToBlock(blockId: string) {
    const node = containerRef.current?.querySelector<HTMLElement>(`[data-block="${blockId}"]`)
    node?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  const headings = useMemo(
    () => article.blocks.filter(block => block.type === 'heading').slice(0, 12),
    [article.blocks]
  )

  const persist = useCallback(
    (anchor: ReadingAnchor, force = false) => {
      const key = `${anchor.block ?? ''}:${(anchor.offset ?? 0).toFixed(2)}`
      if (!force && key === lastSavedRef.current) return
      lastSavedRef.current = key
      void saveProgress(item.id, { anchor: { ...anchor } }).catch(() => undefined)
    },
    [item.id]
  )

  const capturePosition = useCallback(() => {
    if (restoringRef.current) return
    const nodes = containerRef.current?.querySelectorAll<HTMLElement>('[data-block]')
    if (!nodes || nodes.length === 0) return
    const scroller = getScroller()
    const viewportTop = scroller ? scroller.getBoundingClientRect().top : 0
    const viewportHeight = scroller ? scroller.clientHeight : window.innerHeight
    const marker = viewportTop + viewportHeight * 0.3
    let current: HTMLElement | null = null
    for (const node of nodes) {
      if (node.getBoundingClientRect().bottom >= marker) {
        current = node
        break
      }
    }
    if (!current) return
    const rect = current.getBoundingClientRect()
    const offset = Math.min(1, Math.max(0, (marker - rect.top) / Math.max(1, rect.height)))
    const blockIndex = article.blocks.findIndex(block => block.id === current.dataset.block)
    if (blockIndex < 0) return
    const section = article.blocks.slice(0, blockIndex + 1).reverse().find(block => block.type === 'heading')
    persist({
      block: current.dataset.block,
      offset: Number(offset.toFixed(3)),
      section: section?.text.slice(0, 160),
      label: `第 ${blockIndex + 1} 段`,
      percent: Math.round((blockIndex + offset) / article.blocks.length * 100),
    })
  }, [article.blocks, persist, getScroller])

  // Restore once per snapshot: anchor first, ratio fallback for older data.
  useEffect(() => {
    const saved = (item.progress.anchor ?? {}) as ReadingAnchor
    if (!saved.block) return
    restoringRef.current = true
    const frame = requestAnimationFrame(() => {
      const node = containerRef.current?.querySelector<HTMLElement>(`[data-block="${saved.block}"]`)
      if (node) {
        const scroller = getScroller()
        const viewportTop = scroller ? scroller.getBoundingClientRect().top : 0
        const viewportHeight = scroller ? scroller.clientHeight : window.innerHeight
        const rect = node.getBoundingClientRect()
        const marker = viewportTop + viewportHeight * 0.3
        const delta = rect.top - marker + (saved.offset ?? 0) * rect.height
        if (scroller) {
          scroller.scrollTop = Math.max(0, scroller.scrollTop + delta)
        } else {
          window.scrollTo({ top: Math.max(0, window.scrollY + delta) })
        }
      }
      window.setTimeout(() => {
        restoringRef.current = false
      }, 150)
    })
    return () => cancelAnimationFrame(frame)
  }, [article.item_id, item.progress.anchor, getScroller])

  useEffect(() => {
    let pending = false
    // Scroll does not bubble, but it does travel in the capture phase, so one
    // document-level capture listener sees nested page scrollers too.
    const target: Document = document
    const onScroll = () => {
      if (pending || restoringRef.current) return
      pending = true
      window.setTimeout(() => {
        pending = false
        capturePosition()
      }, SAVE_THROTTLE_MS)
    }
    // The final position must survive a reload even if the last scroll was
    // still inside the throttle window.
    const flush = () => capturePosition()
    target.addEventListener('scroll', onScroll, {
      capture: true,
      passive: true,
    } as AddEventListenerOptions)
    window.addEventListener('pagehide', flush)
    const onHidden = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      target.removeEventListener('scroll', onScroll, { capture: true } as EventListenerOptions)
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onHidden)
    }
  }, [capturePosition, getScroller])

  // 目录只在高置信标题存在时才渲染。注意 grid 模板里有两列，若导航不渲染而
  // 仍套两列模板，正文会落进 150px 的第一列 —— 公众号文章经常没有语义标题，
  // 这条路径必须显式分开。
  const showToc = !focus && headings.length > 1

  return (
    <div
      className={
        focus
          ? 'mx-auto max-w-[760px]'
          : showToc
            ? 'grid gap-8 lg:grid-cols-[150px_minmax(0,1fr)]'
            : 'max-w-[760px]'
      }
    >
      {showToc && (
        <nav aria-label="文章目录" className="hidden self-start lg:sticky lg:top-6 lg:block">
          <p className="text-muted mb-2 text-[11px]">这篇文章</p>
          <ul className="flex flex-col gap-1">
            {headings.map(heading => (
              <li key={heading.id}>
                <button
                  type="button"
                  onClick={() => {
                    const node = containerRef.current?.querySelector<HTMLElement>(
                      `[data-block="${heading.id}"]`
                    )
                    node?.scrollIntoView({ block: 'start', behavior: 'smooth' })
                  }}
                  className="lib-focus hover:text-accent w-full rounded px-1 py-1 text-left text-[12px] leading-relaxed text-[#6c756f]"
                >
                  {heading.text}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}

      <div ref={containerRef} className={focus ? '' : 'min-w-0'}>
        {!focus && (
          <>
            <span className="text-accent text-[11px] font-semibold tracking-[2px]">
              {article.site || '网页'} · 本地正文快照
            </span>
            <h1
              className="text-ink mt-2 leading-snug font-semibold tracking-[-0.4px]"
              style={{
                fontFamily: 'var(--font-display)',
                fontSize: readingSize === 'large' ? '34px' : '31px',
              }}
            >
              {article.title}
            </h1>
            <div className="text-muted mt-3 flex flex-wrap items-center gap-3 text-[11px]">
              <span>{article.author || item.author || '未知作者'}</span>
              <span>{Math.max(1, Math.round(article.reading_seconds / 60))} 分钟阅读</span>
              <span>归档于 {article.archived_at.slice(0, 10)}</span>
            </div>
          </>
        )}

        {showToc && (
          <div className="mt-4 lg:hidden">
            <button
              type="button"
              onClick={() => setTocOpen(value => !value)}
              aria-expanded={tocOpen}
              className="lib-focus lib-tap border-line bg-paper text-ink-soft inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-3 py-1.5 text-[11px]"
            >
              目录（{headings.length}）
            </button>
            {tocOpen && (
              <ol className="bg-accent-wash mt-2 flex flex-col gap-1 rounded-md p-2">
                {headings.map(heading => (
                  <li key={heading.id}>
                    <button
                      type="button"
                      onClick={() => {
                        scrollToBlock(heading.id)
                        setTocOpen(false)
                      }}
                      className="lib-focus text-ink-soft w-full rounded px-1.5 py-1 text-left text-[12px]"
                    >
                      {heading.text}
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}

        {!focus && (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setMarking(value => !value)}
              aria-pressed={marking}
              className={`lib-focus inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-3 py-1.5 text-[11px] ${
                marking
                  ? 'border-accent bg-accent-soft text-accent'
                  : 'border-line bg-paper text-ink-soft'
              }`}
            >
              <Highlighter className="h-3.5 w-3.5" aria-hidden="true" />
              {marking ? '点击段落标记 / 取消' : '标记重点'}
            </button>
            <span className="text-muted text-[11px]">{annotations.length} 处标记</span>
          </div>
        )}

        {!focus && annotations.length > 0 && (
          <ol className="mt-3 flex flex-col gap-1.5 rounded-md bg-[#f0f4ec] p-3">
            {annotations.map(entry => (
              <li
                key={entry.id}
                className="flex items-start gap-2 text-[11px] leading-relaxed text-[#4c5c50]"
              >
                <button
                  type="button"
                  onClick={() => scrollToBlock(entry.block_id)}
                  className="lib-focus hover:text-accent min-w-0 flex-1 text-left"
                >
                  {entry.quote || entry.block_id}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAnnotations(current => current.filter(row => row.id !== entry.id))
                    void removeAnnotation(item.id, entry.id).catch(() => {
                      setAnnotations(current => [...current, entry])
                      toast.error('取消标记失败')
                    })
                  }}
                  aria-label="取消这条标记"
                  className="lib-focus text-muted hover:text-warn shrink-0"
                >
                  取消
                </button>
              </li>
            ))}
          </ol>
        )}

        <div className="mt-7">
          {article.images_expected !== undefined &&
            article.images_expected > article.blocks.filter(block => block.type === 'image').length && (
              <p className="text-muted mb-4 text-xs">部分原图暂时无法保存，以下是已归档的内容。</p>
            )}
          {article.blocks.map(block => {
            if (block.type === 'image') {
              return (
                <figure key={block.id} data-block={block.id} className="my-6">
                  {block.live_src ? (
                    <video
                      src={apiUrl(block.live_src)}
                      poster={apiUrl(block.src ?? '')}
                      aria-label={block.text || '小红书实况照片'}
                      controls
                      playsInline
                      preload="none"
                      className="border-line bg-paper w-full rounded-lg border"
                    />
                  ) : (
                    <img
                      src={apiUrl(block.src ?? '')}
                      alt={block.text || '文章配图'}
                      loading="lazy"
                      className="border-line bg-paper w-full rounded-lg border"
                    />
                  )}
                  {block.text && (
                    <figcaption className="text-muted mt-2 text-center text-[11px]">
                      {block.text}
                    </figcaption>
                  )}
                </figure>
              )
            }
            if (block.type === 'heading') {
              return (
                <h2
                  key={block.id}
                  data-block={block.id}
                  style={blockStyle(block, readingSize)}
                  onClick={marking ? () => annotationMutation.mutate(block) : undefined}
                  className={`text-ink ${annotated.has(block.id) ? 'border-accent border-l-2 pl-3' : ''} ${
                    marking ? 'hover:bg-accent-wash cursor-pointer' : ''
                  }`}
                >
                  {block.text}
                </h2>
              )
            }
            if (block.type === 'list') {
              return (
                <p key={block.id} data-block={block.id} style={blockStyle(block, readingSize)}>
                  · {block.text}
                </p>
              )
            }
            if (block.type === 'quote') {
              return (
                <blockquote
                  key={block.id}
                  data-block={block.id}
                  style={blockStyle(block, readingSize)}
                >
                  {block.text}
                </blockquote>
              )
            }
            if (block.type === 'code') {
              return (
                <pre key={block.id} data-block={block.id} style={blockStyle(block, readingSize)}>
                  {block.text}
                </pre>
              )
            }
            return (
              <p
                key={block.id}
                data-block={block.id}
                style={blockStyle(block, readingSize)}
                onClick={marking ? () => annotationMutation.mutate(block) : undefined}
                className={`${annotated.has(block.id) ? 'border-accent bg-accent-wash border-l-2 pl-3' : ''} ${
                  marking ? 'hover:bg-accent-wash cursor-pointer' : ''
                }`}
              >
                {block.text}
              </p>
            )
          })}
        </div>

        <p className="border-line text-muted mt-10 border-t pt-4 text-[11px] leading-relaxed">
          这是保存在本地的正文快照，不依赖原网站。原链接若有更新，以你收藏时的内容为准。
        </p>
      </div>
    </div>
  )
}
