import { QueryClient } from '@tanstack/react-query'

/**
 * Server data lives here; Zustand is reserved for UI state. Library writes
 * invalidate the affected queries so a star toggle and the sidebar counts can
 * never drift apart.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
})

export const queryKeys = {
  items: (filters: Record<string, unknown>) => ['library', 'items', filters] as const,
  item: (id: string) => ['library', 'item', id] as const,
  facets: () => ['library', 'facets'] as const,
  collections: () => ['library', 'collections'] as const,
}
