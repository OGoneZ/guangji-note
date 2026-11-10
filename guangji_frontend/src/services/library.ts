import request from '@/utils/request'
import { progressEvent, type ProgressPayload } from '@/lib/progress'
import type {
  Annotation,
  ArticleSnapshot,
  BulkAction,
  Chapter,
  ContentItemDetail,
  CreateItemInput,
  CreateItemResult,
  LibraryCollection,
  LibraryFacets,
  LibraryFilters,
  LibraryPage,
} from '@/types/library'

function toParams(filters: LibraryFilters): Record<string, string | number | boolean> {
  const params: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(filters)) {
    if (value === undefined || value === null || value === '' || value === false) continue
    params[key] = value as string | number | boolean
  }
  return params
}

export const listItems = (filters: LibraryFilters): Promise<LibraryPage> =>
  request.get('/library/items', { params: toParams(filters), suppressToast: true })

export const getItem = (id: string): Promise<ContentItemDetail> =>
  request.get(`/library/items/${id}`, { suppressToast: true })

export const previewCollection = (url: string): Promise<{
  kind: string; platform: string; url: string; existing: ContentItemDetail | null
}> => request.post('/library/items/preview', { url }, { suppressToast: true })

export const createItem = (input: CreateItemInput): Promise<CreateItemResult> =>
  request.post('/library/items', input, { suppressToast: true })

export const updateItem = (
  id: string,
  patch: Partial<Pick<ContentItemDetail, 'title' | 'author' | 'starred' | 'later' | 'trashed'>> & {
    tags?: string[]
    collection_ids?: string[]
    expected_revision?: number
  }
): Promise<ContentItemDetail> => request.patch(`/library/items/${id}`, patch)

export const trashItem = (id: string): Promise<ContentItemDetail> =>
  request.post(`/library/items/${id}/trash`)

export const restoreItem = (id: string): Promise<ContentItemDetail> =>
  request.post(`/library/items/${id}/restore`)

export const saveProgress = (id: string, payload: ProgressPayload) =>
  request.put(`/library/items/${id}/progress`, progressEvent(payload))

export const savePersonalNote = (id: string, content: string) =>
  request.put(`/library/items/${id}/note`, { content }, { suppressToast: true })

export const getFacets = (): Promise<LibraryFacets> => request.get('/library/facets')

export const listCollections = (): Promise<LibraryCollection[]> =>
  request.get('/library/collections')

export const createCollection = (name: string): Promise<LibraryCollection> =>
  request.post('/library/collections', { name }, { suppressToast: true })

export const renameCollection = (id: string, name: string): Promise<LibraryCollection> =>
  request.patch(`/library/collections/${id}`, { name }, { suppressToast: true })

export const deleteCollection = (id: string): Promise<null> =>
  request.delete(`/library/collections/${id}`)

export interface ArchiveJob {
  progress?: {
    stage?: string
    percent?: number | null
    message?: string
    downloaded_bytes?: number
    total_bytes?: number | null
    speed?: number | null
    eta?: number | null
    completed_seconds?: number
    total_seconds?: number
  }
  id: string
  item_id: string
  item_title?: string
  kind: string
  status: 'queued' | 'running' | 'ready' | 'failed' | 'canceled'
  stage: string
  attempts: number
  max_attempts: number
  error_code: string
  error_message: string
  cancel_requested: boolean
  created_at: string | null
  started_at: string | null
  finished_at: string | null
}

export const archiveItem = (id: string): Promise<{ job: ArchiveJob; created: boolean }> =>
  request.post(`/library/items/${id}/archive`, undefined, { suppressToast: true })

export const listItemAssets = (
  id: string
): Promise<
  { id: string; kind: string; bytes: number; sha256: string | null; status: string; url: string }[]
> => request.get(`/library/items/${id}/assets`)

export const listJobs = (itemId = ''): Promise<ArchiveJob[]> =>
  request.get('/library/jobs', { params: itemId ? { item_id: itemId, current: true } : {}, suppressToast: true })

export type QueueTab = 'active' | 'attention' | 'history'

export const getQueue = (tab: QueueTab, offset = 0): Promise<{
  jobs: ArchiveJob[]
  counts: Record<QueueTab, number>
  next_offset: number | null
}> => request.get('/library/queue', { params: { tab, offset }, suppressToast: true })

export const retryJob = (jobId: string): Promise<ArchiveJob> =>
  request.post(`/library/jobs/${jobId}/retry`, undefined, { suppressToast: true })

export const cancelJob = (jobId: string): Promise<ArchiveJob> =>
  request.post(`/library/jobs/${jobId}/cancel`, undefined, { suppressToast: true })

export const getStorage = (): Promise<{
  /** Non-identifying label (last two path segments); the absolute path is private. */
  archive_label: string
  total_bytes: number
  free_bytes: number
  used_bytes: number
  archived_files: number
  archived_bytes: number
  max_height: number
}> => request.get('/library/storage')

export const getArticle = (id: string): Promise<ArticleSnapshot> =>
  request.get(`/library/items/${id}/article`, { suppressToast: true })

export interface TranscriptSegment {
  start: number
  end: number
  text: string
  speaker?: string
  speaker_name?: string
}

export interface TranscriptPayload {
  revision: string
  item_id: string
  language: string
  source: string
  timestamps_trusted: boolean
  full_text: string
  segments: TranscriptSegment[]
}

export interface NoteVersionSummary {
  id: string
  model_name: string
  style: string
  created_at: string | null
  preview: string
  is_default: boolean
}

export interface NoteVersion {
  id: string
  content: string
  model_name: string
  style: string
  created_at: string | null
}

export interface AskResult {
  answer: string
  model_name: string
  citations: { seconds: number; label: string }[]
  /** Article answers cite paragraphs instead of timestamps. */
  anchors?: { block_id: string; label: string }[]
  used_segments: number
  timestamps_trusted: boolean
}

export const getTranscript = (id: string): Promise<TranscriptPayload> =>
  request.get(`/library/items/${id}/transcript`, { suppressToast: true })

export const renameTranscriptSpeaker = (id: string, speaker: string, name: string, revision: string): Promise<TranscriptPayload> =>
  request.patch(
    `/library/items/${id}/transcript/speakers/${encodeURIComponent(speaker)}`,
    { name, revision },
    { suppressToast: true }
  )

export const startTranscript = (id: string, numSpeakers?: number) =>
  request.post(
    `/library/items/${id}/transcript${numSpeakers ? `?num_speakers=${numSpeakers}` : ''}`,
    undefined,
    { suppressToast: true }
  )

export const listNotes = (id: string): Promise<NoteVersionSummary[]> =>
  request.get(`/library/items/${id}/notes`, { suppressToast: true })

export const setDefaultNote = (id: string, versionId: string): Promise<NoteVersionSummary[]> =>
  request.put(`/library/items/${id}/notes/${versionId}/default`, {}, { suppressToast: true })

export const getNote = (id: string, versionId: string): Promise<NoteVersion> =>
  request.get(`/library/items/${id}/notes/${versionId}`, { suppressToast: true })

export const startNote = (
  id: string,
  payload: { style?: string; provider_id?: string | null; model_name?: string | null }
) => request.post(`/library/items/${id}/notes`, payload, { suppressToast: true })

export const askItem = (id: string, question: string): Promise<AskResult> =>
  request.post(`/library/items/${id}/ask`, { question }, { suppressToast: true })

/** The conversation lives on the server, so it survives a reload. */
export interface AskTurn {
  id: string
  role: 'user' | 'assistant'
  content: string
  citations: { seconds: number; label: string }[]
  anchors: { block_id: string; label: string }[]
  created_at: string | null
}

export const listAskTurns = (id: string): Promise<AskTurn[]> =>
  request.get(`/library/items/${id}/ask`, { suppressToast: true })

export const clearAskTurns = (id: string): Promise<{ item_id: string; cleared: boolean }> =>
  request.delete(`/library/items/${id}/ask`, { suppressToast: true })

export const getChapters = (id: string): Promise<Chapter[]> =>
  request.get(`/library/items/${id}/chapters`, { suppressToast: true })

export const listAnnotations = (id: string): Promise<Annotation[]> =>
  request.get(`/library/items/${id}/annotations`, { suppressToast: true })

export const addAnnotation = (
  id: string,
  payload: {
    block_id: string
    quote?: string
    note?: string
    char_start?: number
    char_end?: number
    context_before?: string
    context_after?: string
  }
): Promise<Annotation> =>
  request.post(`/library/items/${id}/annotations`, payload, { suppressToast: true })

export const removeAnnotation = (id: string, annotationId: string): Promise<null> =>
  request.delete(`/library/items/${id}/annotations/${annotationId}`)

export const bulkAction = (
  itemIds: string[],
  action: BulkAction,
  collectionId = ''
): Promise<{ updated: number; action: string; item_ids: string[] }> =>
  request.post('/library/items/bulk', { item_ids: itemIds, action, collection_id: collectionId })

export interface LibraryPreferences {
  archive_on_collect: boolean
  note_on_collect: boolean
  note_style: string
  note_provider_id: string
  note_model_name: string
}

export const getPreferences = (): Promise<LibraryPreferences> => request.get('/library/preferences', { suppressToast: true })

export const updatePreferences = (
  patch: Partial<LibraryPreferences>
): Promise<LibraryPreferences> => request.patch('/library/preferences', patch)

export interface TrashPreview {
  items: number
  files: number
  bytes: number
  snapshot: string
}

export const trashPreview = (): Promise<TrashPreview> => request.get('/library/trash/preview', { suppressToast: true })

export const purgeTrash = (snapshot: string): Promise<{ items: number; folders: number; remaining?: number }> =>
  request.post('/library/trash/purge', undefined, {
    params: { confirm: true, snapshot }, suppressToast: true,
  })
