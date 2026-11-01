import { useCallback, useEffect, useState } from 'react'

/**
 * Small, local-only view preferences. Anything that changes server-side
 * behaviour belongs to the backend settings API instead of here.
 */
export interface ViewPreferences {
  density: 'comfortable' | 'compact'
  readingSize: 'normal' | 'large'
}

const KEY = 'guangji.view-preferences'
const DEFAULTS: ViewPreferences = { density: 'comfortable', readingSize: 'normal' }

function read(): ViewPreferences {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return DEFAULTS
    const parsed = JSON.parse(raw) as Partial<ViewPreferences>
    return {
      density: parsed.density === 'compact' ? 'compact' : 'comfortable',
      readingSize: parsed.readingSize === 'large' ? 'large' : 'normal',
    }
  } catch {
    return DEFAULTS
  }
}

export function useViewPreferences() {
  const [preferences, setPreferences] = useState<ViewPreferences>(read)

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(preferences))
    } catch {
      // Private-mode browsers: preferences simply do not persist.
    }
  }, [preferences])

  const update = useCallback((patch: Partial<ViewPreferences>) => {
    setPreferences(current => ({ ...current, ...patch }))
  }, [])

  return { preferences, update }
}
