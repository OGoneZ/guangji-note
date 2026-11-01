import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { ArticleBlock, ArticleSnapshot, ContentItemDetail } from '@/types/library'
import { saveProgress } from '@/services/library'

interface ArticleReaderProps {
  item: ContentItemDetail
  article: ArticleSnapshot
  readingSize: 'normal' | 'large'
  focus: boolean
}

interface ReadingAnchor {
  block?: string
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
  const restoringRef = useRef(false)
  const lastSavedRef = useRef<string>('')

  // The app scrolls inside a page panel (#root is overflow:hidden), so the
  // reader must listen on that container instead of window.
  const getScroller = useCallback((): HTMLElement | null => {
    let node = containerRef.current?.parentElement ?? null
    while (node) {
      const style = window.getComputedStyle(node)
      if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) return node
      node = node.parentElement
    }
    return null
  }, [])

  const headings = useMemo(
    () => article.blocks.filter(block => block.type === 'heading').slice(0, 12),
    [article.blocks]
  )

  const persist = useCallback(
    (anchor: ReadingAnchor, force = false) => {
      const key = `${anchor.block ?? ''}:${(anchor.offset ?? 0).toFixed(2)}`
      if (!force && key === lastSavedRef.current) return
      lastSavedRef.current = key
      void saveProgress(item.id, { anchor }).catch(() => undefined)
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
    persist({ block: current.dataset.block, offset: Number(offset.toFixed(3)) })
  }, [persist, getScroller])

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
    target.addEventListener('scroll', onScroll, { capture: true, passive: true } as AddEventListenerOptions)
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

  return (
    <div className={focus ? 'mx-auto max-w-[760px]' : 'grid gap-8 lg:grid-cols-[150px_minmax(0,1fr)]'}>
      {!focus && headings.length > 1 && (
        <nav aria-label="文章目录" className="hidden self-start lg:sticky lg:top-6 lg:block">
          <p className="mb-2 text-[11px] text-muted">这篇文章</p>
          <ul className="flex flex-col gap-1">
            {headings.map(heading => (
              <li key={heading.id}>
                <button
                  type="button"
                  onClick={() => {
                    const node = containerRef.current?.querySelector<HTMLElement>(`[data-block="${heading.id}"]`)
                    node?.scrollIntoView({ block: 'start', behavior: 'smooth' })
                  }}
                  className="lib-focus w-full rounded px-1 py-1 text-left text-[12px] leading-relaxed text-[#6c756f] hover:text-accent"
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
            <span className="text-[11px] font-semibold tracking-[2px] text-accent">
              {article.site || '网页'} · 本地正文快照
            </span>
            <h1
              className="mt-2 font-semibold leading-snug tracking-[-0.4px] text-ink"
              style={{ fontFamily: 'var(--font-display)', fontSize: readingSize === 'large' ? '34px' : '31px' }}
            >
              {article.title}
            </h1>
            <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-muted">
              <span>{article.author || item.author || '未知作者'}</span>
              <span>{Math.max(1, Math.round(article.reading_seconds / 60))} 分钟阅读</span>
              <span>归档于 {article.archived_at.slice(0, 10)}</span>
            </div>
          </>
        )}

        <div className="mt-7">
          {article.blocks.map(block => {
            if (block.type === 'image') {
              return (
                <figure key={block.id} data-block={block.id} className="my-6">
                  <img
                    src={block.src}
                    alt={block.text || '文章配图'}
                    loading="lazy"
                    className="w-full rounded-lg border border-line bg-paper"
                  />
                  {block.text && (
                    <figcaption className="mt-2 text-center text-[11px] text-muted">{block.text}</figcaption>
                  )}
                </figure>
              )
            }
            if (block.type === 'heading') {
              return (
                <h2 key={block.id} data-block={block.id} style={blockStyle(block, readingSize)} className="text-ink">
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
                <blockquote key={block.id} data-block={block.id} style={blockStyle(block, readingSize)}>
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
              <p key={block.id} data-block={block.id} style={blockStyle(block, readingSize)}>
                {block.text}
              </p>
            )
          })}
        </div>

        <p className="mt-10 border-t border-line pt-4 text-[11px] leading-relaxed text-muted">
          这是保存在本地的正文快照，不依赖原网站。原链接若有更新，以你收藏时的内容为准。
        </p>
      </div>
    </div>
  )
}
