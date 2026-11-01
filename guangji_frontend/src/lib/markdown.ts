/**
 * Fenced blocks and inline code, kept verbatim: a code sample may legitimately
 * contain `\(` or `$`, and rewriting it would corrupt what the user is reading.
 */
const CODE_CHUNK = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g

const DISPLAY_MATH = /\\\[([\s\S]+?)\\\]/g
const INLINE_MATH = /\\\(([\s\S]+?)\\\)/g

/**
 * Models answer in two different LaTeX dialects. remark-math only understands
 * `$`/`$$`, while much of the generated content uses the `\(...\)` / `\[...\]`
 * pair. Notes are stored, so the reader has to accept both instead of relying on
 * regenerating old content.
 */
export function normalizeMath(source: string): string {
  if (!source) return ''
  return source
    .split(CODE_CHUNK)
    .map((chunk, index) =>
      // Odd indexes are the captured code chunks.
      index % 2 === 1
        ? chunk
        : chunk
            .replace(DISPLAY_MATH, (_match, body: string) => `\n$$\n${body.trim()}\n$$\n`)
            .replace(INLINE_MATH, (_match, body: string) => `$${body.trim()}$`)
    )
    .join('')
}
