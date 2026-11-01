/**
 * Fenced blocks and inline code, kept verbatim: a code sample may legitimately
 * contain `\(` or `$`, and rewriting it would corrupt what the user is reading.
 */
const CODE_CHUNK = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g

const DISPLAY_MATH = /\\\[([\s\S]+?)\\\]/g
const INLINE_MATH = /\\\(([\s\S]+?)\\\)/g

/** `[mm:ss]` / `[hh:mm:ss]` — the citation form the answer prompt asks for. */
const TIME_CITATION = /\[(\d{1,2}):([0-5]\d)(?::([0-5]\d))?\]/g
/** `[§N]` — the citation form used for article paragraphs. */
const BLOCK_CITATION = /\[§(\d{1,4})\]/g

export const SEEK_SCHEME = '#seek='
export const BLOCK_SCHEME = '#block='

function secondsOf(hours: string, minutes: string, seconds?: string): number {
  return seconds
    ? Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)
    : Number(hours) * 60 + Number(minutes)
}

/**
 * Turn an answer's own citations into in-page jump targets.
 *
 * The citation sits at the end of the sentence it came from, so it is the place
 * a reader actually wants to click; a separate chip row makes them map a label
 * back onto the text by hand.
 */
export function linkifyCitations(
  source: string,
  anchors: { block_id: string; label: string }[] = []
): string {
  if (!source) return ''
  const blockByLabel = new Map(anchors.map(anchor => [anchor.label, anchor.block_id]))
  return source
    .split(CODE_CHUNK)
    .map((chunk, index) => {
      // Odd indexes are the captured code chunks: never rewrite them.
      if (index % 2 === 1) return chunk
      return chunk
        .replace(TIME_CITATION, (match, hours: string, minutes: string, seconds?: string) => {
          const total = secondsOf(hours, minutes, seconds)
          return `[${match.slice(1, -1)}](${SEEK_SCHEME}${total})`
        })
        .replace(BLOCK_CITATION, (match, number: string) => {
          const blockId = blockByLabel.get(`§${number}`)
          return blockId ? `[${match.slice(1, -1)}](${BLOCK_SCHEME}${blockId})` : match
        })
    })
    .join('')
}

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
