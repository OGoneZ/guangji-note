export type ItemKind = 'video' | 'article' | 'link'

export type ArchiveStatus =
  | 'none'
  | 'queued'
  | 'running'
  | 'verifying'
  | 'ready'
  | 'failed'
  | 'canceled'
  | 'missing'

export type JobStatus = 'none' | 'queued' | 'running' | 'ready' | 'failed' | 'canceled'

export interface ContentCollection {
  id: string
  name: string
}

export interface ContentItem {
  id: string
  kind: ItemKind
  title: string
  author: string
  canonical_url: string
  excerpt: string
  cover_asset_id: string | null
  duration_seconds: number | null
  reading_seconds: number | null
  starred: boolean
  later: boolean
  source_status: string
  archive_status: ArchiveStatus
  transcript_status: JobStatus
  note_status: JobStatus
  trashed: boolean
  trashed_at: string | null
  revision: number
  created_at: string
  updated_at: string
  platform: string
  source_id: string | null
  source_url: string
  tags: string[]
  collections: ContentCollection[]
  /** Present on list responses; enough for the continue row. */
  position_seconds?: number | null
  reading_location?: string
  reading_percent?: number
  search_match?: { source: string; before: string; text: string; after: string } | null
}

export interface ContentProgress {
  position_seconds: number | null
  anchor: Record<string, unknown>
  updated_at: string | null
}

export interface ContentItemDetail extends ContentItem {
  progress: ContentProgress
  personal_note: { content: string; updated_at: string | null }
  /**
   * 逐字稿来源。`platform-subtitles` 表示平台自带字幕，其余（remote-asr /
   * fast-whisper 等）都是我们自己语音识别得到的。
   */
  transcript_source: string
}

export interface LibraryPage {
  items: ContentItem[]
  next_cursor: string | null
  total?: number
}

export interface LibraryCollection {
  id: string
  name: string
  position: number
  count: number
  created_at?: string
}

export interface LibraryFacets {
  total: number
  starred: number
  later: number
  archived: number
  trashed: number
  platforms: { platform: string; count: number }[]
  collections: { id: string; name: string; count: number }[]
  tags: { name: string; count: number }[]
}

export interface LibraryFilters {
  q?: string
  kind?: ItemKind | ''
  platform?: string
  collection_id?: string
  tag?: string
  starred?: boolean
  later?: boolean
  /** Only items with real, unfinished progress (continue row). */
  in_progress?: boolean
  trashed?: boolean
  sort?: 'new' | 'old'
  limit?: number
  cursor?: string
}

export interface CreateItemInput {
  url: string
  title?: string
  author?: string
  collection_ids?: string[]
  tags?: string[]
  /** Optional follow-up work queued together with the collection. */
  archive?: boolean
  note?: boolean
  style?: string
  /** '', '720p', '1080p', 'original' — empty follows the backend default. */
  quality?: string
  provider_id?: string
  model_name?: string
}

export interface QueuedJob {
  id: string
  item_id: string
  kind: string
  status: string
  stage: string
  error_code: string
  error_message: string
}

export interface CreateItemResult {
  item: ContentItemDetail
  created: boolean
  jobs: QueuedJob[]
  warnings?: string[]
}

export interface ArticleBlock {
  id: string
  type: 'heading' | 'paragraph' | 'quote' | 'list' | 'code' | 'image'
  text: string
  level?: number
  ordered?: boolean
  src?: string
  live_src?: string
}

export interface ArticleSnapshot {
  item_id: string
  title: string
  author: string
  site: string
  source_url: string
  archived_at: string
  reading_seconds: number
  text_chars: number
  blocks: ArticleBlock[]
  images_expected?: number
}

export interface Chapter {
  start: number
  end: number
  title: string
}

export interface Annotation {
  id: string
  block_id: string
  quote: string
  note: string
  char_start: number
  char_end: number
  context_before: string
  context_after: string
  created_at: string | null
}

export type BulkAction =
  | 'trash'
  | 'restore'
  | 'star'
  | 'later'
  | 'add_collection'
  | 'remove_collection'
