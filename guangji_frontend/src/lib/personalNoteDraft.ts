/** Drafts are scoped to the backend, not just an item ID. */
const PREFIX = 'guangji.personal-note.draft:'
const memory = new Map<string, { content: string; persisted: boolean; previousRaw?: string | null }>()

export interface DraftStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function draftKey(scope: string, itemId: string): string {
  return `${PREFIX}${encodeURIComponent(scope)}:${encodeURIComponent(itemId)}`
}

export function readNoteDraft(key: string, storage: DraftStorage) {
  // A quota error may leave an older disk copy. Prefer newer typing still in memory.
  const pending = memory.get(key)
  if (pending && !pending.persisted) return { content: pending.content, persisted: false }
  try {
    const value = storage.getItem(key)
    if (value !== null) {
      const parsed: unknown = JSON.parse(value)
      if (typeof parsed === 'object' && parsed !== null && 'content' in parsed && typeof parsed.content === 'string') {
        memory.set(key, { content: parsed.content, persisted: true })
        return { content: parsed.content, persisted: true }
      }
    }
    return { content: memory.get(key)?.content, persisted: !memory.has(key) }
  } catch {
    return { content: memory.get(key)?.content, persisted: false }
  }
}

export function writeNoteDraft(key: string, content: string, storage: DraftStorage): boolean {
  let previousRaw: string | null | undefined
  try { previousRaw = storage.getItem(key) } catch { /* Restricted storage has no readable predecessor. */ }
  memory.set(key, { content, persisted: false, previousRaw })
  try {
    storage.setItem(key, JSON.stringify({ content }))
    memory.set(key, { content, persisted: true })
    return true
  } catch {
    return false
  }
}

/** A completed save must never erase typing performed after that request started. */
export function clearSavedDraft(key: string, savedContent: string, storage: DraftStorage): void {
  const pending = memory.get(key)
  if (pending?.content === savedContent) memory.delete(key)
  try {
    const raw = storage.getItem(key)
    if (raw !== null && (JSON.parse(raw)?.content === savedContent
      || (pending?.content === savedContent && !pending.persisted && pending.previousRaw === raw))) {
      storage.removeItem(key)
    }
  } catch {
    // Keep the persisted draft when storage is temporarily inaccessible.
  }
}
