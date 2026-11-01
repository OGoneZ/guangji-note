import ReactMarkdown from 'react-markdown'
import type { Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { normalizeMath } from '@/lib/markdown'

const components: Components = {
  // Wide tables scroll on their own instead of forcing the page sideways.
  table: ({ children }) => (
    <div className="lib-table-scroll lib-scroll">
      <table>{children}</table>
    </div>
  ),
  // Generated links must not navigate the reader away from their note.
  a: ({ children, href }) => (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  ),
}

interface MarkdownProps {
  children: string
  className?: string
}

/** One renderer for notes, article answers and anything else model-authored. */
export default function Markdown({ children, className }: MarkdownProps) {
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
