import type { LibraryPage } from '@/types/library'

export const LIBRARY_CACHE_PREFIX = 'guangji.library.cache:'

type CachedPage = LibraryPage & { cached_at?: number }

export function readCachedPages(): CachedPage[] {
  const pages: CachedPage[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(LIBRARY_CACHE_PREFIX)) continue
      try {
        const data = JSON.parse(localStorage.getItem(key) ?? 'null')
        if (Array.isArray(data?.items) && data.items.length) pages.push(data)
      } catch {
        /* A single corrupt cache does not affect other views. */
      }
    }
  } catch {
    /* Storage can be unavailable in private browsing. */
  }
  return pages.sort((a, b) => (b.cached_at ?? 0) - (a.cached_at ?? 0))
}
