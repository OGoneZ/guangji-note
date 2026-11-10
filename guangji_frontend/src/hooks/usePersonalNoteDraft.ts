import { useEffect, useRef, useState } from 'react'
import { clearSavedDraft, draftKey, readNoteDraft, writeNoteDraft, type DraftStorage } from '@/lib/personalNoteDraft'

// Accessing window.localStorage itself can throw in restricted browser contexts.
const storage: DraftStorage = {
  getItem: key => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
  removeItem: key => window.localStorage.removeItem(key),
}
const scope = import.meta.env.VITE_API_BASE_URL || window.location.origin
interface DraftState { id: string; content: string; baseline: string; persisted: boolean }

export function usePersonalNoteDraft(id: string, serverContent: string | undefined) {
  const [state, setState] = useState<DraftState>({ id: '', content: '', baseline: '', persisted: true })
  const current = useRef(state)

  useEffect(() => {
    if (serverContent === undefined) return
    const previous = current.current
    if (previous.id === id && previous.content !== previous.baseline) return
    const saved = readNoteDraft(draftKey(scope, id), storage)
    const next = { id, content: saved.content ?? serverContent, baseline: serverContent, persisted: saved.persisted }
    current.current = next
    setState(next)
  }, [id, serverContent])

  function edit(content: string) {
    const previous = current.current
    if (previous.id !== id) return
    // Persist synchronously, so an immediate reload cannot race a debounced effect.
    const persisted = writeNoteDraft(draftKey(scope, id), content, storage)
    const next = { ...previous, content, persisted }
    current.current = next
    setState(next)
  }

  function saved(itemId: string, content: string) {
    clearSavedDraft(draftKey(scope, itemId), content, storage)
    const previous = current.current
    if (previous.id !== itemId) return
    // The editor may have returned to its old baseline while this request was
    // saving another value. That is still a new draft relative to this receipt.
    const persisted = previous.content !== content
      ? writeNoteDraft(draftKey(scope, itemId), previous.content, storage)
      : previous.persisted
    const next = { ...previous, baseline: content, persisted }
    current.current = next
    setState(next)
  }

  const ready = state.id === id && serverContent !== undefined
  const dirty = ready && state.content !== state.baseline
  useEffect(() => {
    if (!dirty || state.persisted) return
    const preventLoss = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', preventLoss)
    return () => window.removeEventListener('beforeunload', preventLoss)
  }, [dirty, state.persisted])

  return { content: ready ? state.content : '', edit, saved, ready, dirty, persisted: state.persisted }
}
