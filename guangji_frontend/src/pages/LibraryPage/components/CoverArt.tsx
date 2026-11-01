import { useMemo } from 'react'

/**
 * Placeholder artwork derived from the item id.
 *
 * P1 has no stored covers yet, so this keeps the grid legible and stable
 * instead of showing a fake screenshot or a broken image. Once an item has a
 * real cover asset the caller renders it instead.
 */
const PALETTES = [
  ['#263d38', '#5d8672', '#9cb5a3'],
  ['#dacfc4', '#8f9e86', '#526e60'],
  ['#314448', '#5f8781', '#a1bec6'],
  ['#292b3b', '#7f8296', '#c4c4b9'],
  ['#ebece2', '#b7bead', '#61765c'],
  ['#c9c5b5', '#898d7c', '#46534b'],
] as const

function hash(value: string): number {
  let acc = 0
  for (let i = 0; i < value.length; i += 1) acc = (acc * 31 + value.charCodeAt(i)) % 100000
  return acc
}

interface CoverArtProps {
  seed: string
  title: string
  kind: 'video' | 'article' | 'link'
}

export default function CoverArt({ seed, title, kind }: CoverArtProps) {
  const [background, mid, ink] = PALETTES[hash(seed) % PALETTES.length]
  const variant = useMemo(() => hash(seed + kind) % 3, [seed, kind])
  const words = title.replace(/[：:，,。.？?！!]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 2)

  return (
    <svg className="h-full w-full" viewBox="0 0 600 350" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="600" height="350" fill={background} />
      {variant === 0 && (
        <g stroke={mid} strokeWidth="1.4" fill="none" opacity="0.55">
          <circle cx="430" cy="175" r="110" />
          <ellipse cx="430" cy="175" rx="52" ry="110" transform="rotate(38 430 175)" />
          <ellipse cx="430" cy="175" rx="52" ry="110" transform="rotate(-38 430 175)" />
          <path d="M320 175h220" />
        </g>
      )}
      {variant === 1 && (
        <g fill={mid} opacity="0.5">
          <rect x="330" y="40" width="210" height="270" rx="6" />
          <rect x="290" y="70" width="180" height="240" rx="6" fill={background} opacity="0.75" />
          <path d="M360 150h140M360 180h100M360 210h130" stroke={ink} strokeWidth="9" opacity="0.5" />
        </g>
      )}
      {variant === 2 && (
        <g fill={mid} opacity="0.45">
          <circle cx="420" cy="120" r="86" />
          <path d="M0 350 150 200l110 60 90-50 250 90v50z" opacity="0.6" />
        </g>
      )}
      <text x="40" y="150" fill={ink} fontSize="30" fontFamily="Songti SC, Georgia, serif" opacity="0.95">
        {words[0] ?? ''}
      </text>
      {words[1] && (
        <text x="40" y="188" fill={ink} fontSize="30" fontFamily="Songti SC, Georgia, serif" opacity="0.95">
          {words[1]}
        </text>
      )}
      <text x="40" y="305" fill={ink} fontSize="12" fontFamily="ui-monospace, monospace" opacity="0.75">
        {kind === 'video' ? 'VIDEO' : kind === 'article' ? 'READING' : 'LINK'}
      </text>
    </svg>
  )
}
