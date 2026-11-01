import { useMemo } from 'react'
import ReactMarkdown from 'react-markdown'
import type { Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { BLOCK_SCHEME, SEEK_SCHEME, normalizeMath } from '@/lib/markdown'

interface MarkdownProps {
  children: string
  className?: string
  /** Receives SEEK_SCHEME / BLOCK_SCHEME links so they act in the page. */
  onAnchor?: (href: string) => void
}

/** One renderer for notes, article answers and anything else model-authored. */
export default function Markdown({ children, className, onAnchor }: MarkdownProps) {
  const components = useMemo<Components>(
    () => ({
      // Wide tables scroll on their own instead of forcing the page sideways.
      table: ({ children: cells }) => (
        <div className="lib-table-scroll lib-scroll">
          <table>{cells}</table>
        </div>
      ),
      a: ({ children: label, href }) => {
        if (href && onAnchor && (href.startsWith(SEEK_SCHEME) || href.startsWith(BLOCK_SCHEME))) {
          const seek = href.startsWith(SEEK_SCHEME)
          return (
            <button
              type="button"
              onClick={() => onAnchor(href)}
              className={
                seek
                  ? 'lib-focus bg-accent-wash text-accent hover:bg-accent-soft mx-0.5 rounded px-1 py-0 align-baseline text-[0.92em] tabular-nums'
                  : 'lib-focus bg-accent-wash text-accent hover:bg-accent-soft mx-0.5 rounded px-1 py-0 align-baseline text-[0.92em]'
              }
            >
              {label}
            </button>
          )
        }
        // Generated links must not navigate the reader away from their note.
        return (
          <a href={href} target="_blank" rel="noreferrer noopener">
            {label}
          </a>
        )
      },
    }),
    [onAnchor]
  )

  return (
    <div className={className}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: false }]]}
        components={components}
      >
        {normalizeMath(children)}
      </ReactMarkdown>
    </div>
  )
}
