import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, ListOrdered, Loader2, MessageCircle, ScrollText, Sparkles } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import toast from 'react-hot-toast'
import LibrarySelect from '@/components/library/LibrarySelect'
import type { ContentItemDetail } from '@/types/library'
import {
  askItem,
  getChapters,
  getNote,
  getTranscript,
  listNotes,
  startNote,
  startTranscript,
} from '@/services/library'

type Tab = 'note' | 'transcript' | 'chapters' | 'ask'

interface InsightPanelProps {
  item: ContentItemDetail
  onSeek: (seconds: number) => void
  onJumpBlock?: (blockId: string) => void
}

function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

const PENDING = ['queued', 'running']

export default function InsightPanel({ item, onSeek, onJumpBlock }: InsightPanelProps) {
  const queryClient = useQueryClient()
  const [tab, setTab] = useState<Tab>('note')
  const [versionId, setVersionId] = useState('')
  const [question, setQuestion] = useState('')
  const [exchange, setExchange] = useState<{ role: 'user' | 'assistant'; content: string }[]>([])
  const [citations, setCitations] = useState<{ seconds: number; label: string }[]>([])
  const [anchors, setAnchors] = useState<{ block_id: string; label: string }[]>([])

  const notePending = PENDING.includes(item.note_status)
  const transcriptPending = PENDING.includes(item.transcript_status)

  const notesQuery = useQuery({
    queryKey: ['library', 'notes', item.id],
    queryFn: () => listNotes(item.id),
    refetchInterval: notePending ? 2500 : false,
  })

  const versions = notesQuery.data ?? []
  const activeVersionId = versionId || versions[0]?.id || ''
  const noteQuery = useQuery({
    queryKey: ['library', 'note', item.id, activeVersionId],
    queryFn: () => getNote(item.id, activeVersionId),
    enabled: Boolean(activeVersionId),
  })

  const chaptersQuery = useQuery({
    queryKey: ['library', 'chapters', item.id],
    queryFn: () => getChapters(item.id),
    enabled: tab === 'chapters',
    retry: false,
  })

  const transcriptQuery = useQuery({
    queryKey: ['library', 'transcript', item.id],
    queryFn: () => getTranscript(item.id),
    enabled: tab === 'transcript',
    retry: false,
    refetchInterval: transcriptPending ? 2500 : false,
  })

  useEffect(() => {
    if (!transcriptPending && notePending) {
      queryClient.invalidateQueries({ queryKey: ['library', 'notes', item.id] })
    }
  }, [transcriptPending, notePending, item.id, queryClient])

  const noteMutation = useMutation({
    mutationFn: () => startNote(item.id, {}),
    onSuccess: () => {
      toast.success('已加入笔记队列')
      queryClient.invalidateQueries({ queryKey: ['library'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '无法开始生成笔记'),
  })

  const transcriptMutation = useMutation({
    mutationFn: () => startTranscript(item.id),
    onSuccess: () => {
      toast.success('已加入转写队列')
      queryClient.invalidateQueries({ queryKey: ['library'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '无法开始转写'),
  })

  const askMutation = useMutation({
    mutationFn: (text: string) => askItem(item.id, text, exchange),
    onSuccess: data => {
      setExchange(current => [...current, { role: 'assistant', content: data.answer }])
      setCitations(data.citations)
      setAnchors(data.anchors ?? [])
    },
    onError: (err: { msg?: string }) => {
      setExchange(current => [...current, { role: 'assistant', content: err?.msg || '问答失败，请稍后再试' }])
      setCitations([])
    },
  })

  const segments = useMemo(() => transcriptQuery.data?.segments ?? [], [transcriptQuery.data])

  const tabs: { id: Tab; label: string; icon: typeof BookOpen }[] = [
    { id: 'note', label: '笔记', icon: BookOpen },
    // Timeline views only exist for video with a real timeline.
    ...(item.kind === 'video'
      ? ([
          { id: 'chapters', label: '章节', icon: ListOrdered },
          { id: 'transcript', label: '逐字稿', icon: ScrollText },
        ] as { id: Tab; label: string; icon: typeof BookOpen }[])
      : []),
    { id: 'ask', label: '问答', icon: MessageCircle },
  ]

  return (
    <section className="flex h-full flex-col">
      <div className="flex items-center justify-between">
        <h2 className="text-[14px] font-semibold text-ink">理解这份内容</h2>
        <Sparkles className="h-4 w-4 text-muted" aria-hidden="true" />
      </div>

      <div className="mt-4 flex gap-1 border-b border-line pb-2" role="tablist" aria-label="内容理解">
        {tabs.map(entry => {
          const Icon = entry.icon
          const active = tab === entry.id
          return (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(entry.id)}
              className={`lib-focus inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] ${
                active ? 'bg-accent-soft font-semibold text-accent' : 'text-muted hover:bg-[#eef1eb]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {entry.label}
            </button>
          )
        })}
      </div>

      <div className="lib-scroll mt-4 min-h-0 flex-1 overflow-y-auto pr-1">
        {tab === 'note' && (
          <div>
            {notePending && (
              <p className="mb-3 inline-flex items-center gap-1.5 text-[11px] text-info">
                <Loader2 className="h-3 w-3 animate-spin" /> 正在生成笔记…
              </p>
            )}

            {versions.length === 0 && !notePending && (
              <div>
                <p className="text-[12px] leading-relaxed text-muted">
                  {item.note_status === 'failed'
                    ? '上次生成没有成功。笔记失败不影响收藏与本地归档，可以单独重试。'
                    : '还没有笔记。笔记基于转写生成，不影响收藏本身。'}
                </p>
                <button
                  type="button"
                  onClick={() => noteMutation.mutate()}
                  disabled={noteMutation.isPending}
                  className="lib-focus mt-3 inline-flex items-center gap-1.5 rounded-[var(--radius-control)] bg-accent px-3 py-1.5 text-[12px] font-medium text-white hover:bg-accent-strong disabled:opacity-60"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  {item.note_status === 'failed' ? '重试生成笔记' : '生成笔记'}
                </button>
              </div>
            )}

            {versions.length > 0 && (
              <>
                <div className="mb-3 flex flex-wrap items-center gap-2 text-[10px] text-muted">
                  <div className="w-[190px]">
                    <LibrarySelect
                      variant="filter"
                      ariaLabel="笔记版本"
                      value={activeVersionId}
                      onChange={setVersionId}
                      options={versions.map((version, index) => ({
                        value: version.id,
                        label: `${index === 0 ? '最新 · ' : ''}${(version.created_at ?? '').slice(5, 16).replace('T', ' ')}`,
                        description: version.model_name || undefined,
                      }))}
                    />
                  </div>
                  <span>{versions.length} 个版本</span>
                  <button
                    type="button"
                    onClick={() => noteMutation.mutate()}
                    disabled={noteMutation.isPending}
                    className="lib-focus ml-auto rounded border border-line px-2 py-1 text-[10px] text-ink-soft hover:bg-accent-soft"
                  >
                    生成新版本
                  </button>
                </div>
                <div className="prose-note text-[13px] leading-relaxed text-ink-soft">
                  {noteQuery.data ? (
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{noteQuery.data.content}</ReactMarkdown>
                  ) : (
                    <Loader2 className="h-4 w-4 animate-spin text-muted" />
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {tab === 'chapters' && (
          <div>
            {chaptersQuery.isPending && <Loader2 className="h-4 w-4 animate-spin text-muted" />}
            {chaptersQuery.data?.length === 0 && (
              <p className="text-[12px] leading-relaxed text-muted">
                还没有可跳转的章节。章节来自带时间戳的转写，没有可靠时间戳时不会显示。
              </p>
            )}
            <div className="flex flex-col">
              {(chaptersQuery.data ?? []).map(chapter => (
                <button
                  key={`${chapter.start}-${chapter.title}`}
                  type="button"
                  onClick={() => onSeek(chapter.start)}
                  className="lib-focus flex gap-2.5 border-b border-line py-2.5 text-left text-[12px] leading-relaxed text-ink-soft hover:bg-accent-soft"
                >
                  <span className="shrink-0 pt-0.5 text-[10px] tabular-nums text-accent">
                    {clock(chapter.start)}
                  </span>
                  <span className="line-clamp-2">{chapter.title}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {tab === 'transcript' && (
          <div>
            {transcriptQuery.isPending && <Loader2 className="h-4 w-4 animate-spin text-muted" />}

            {transcriptQuery.isError && (
              <div>
                <p className="text-[12px] leading-relaxed text-muted">
                  还没有可用的逐字稿。优先使用平台字幕，没有字幕时会从本地归档音轨转写。
                </p>
                <button
                  type="button"
                  onClick={() => transcriptMutation.mutate()}
                  disabled={transcriptMutation.isPending || transcriptPending}
                  className="lib-focus mt-3 rounded-[var(--radius-control)] bg-accent px-3 py-1.5 text-[12px] font-medium text-white hover:bg-accent-strong disabled:opacity-60"
                >
                  {transcriptPending ? '正在转写…' : '生成逐字稿'}
                </button>
              </div>
            )}

            {transcriptQuery.data && (
              <>
                <p className="mb-2 text-[10px] text-muted">
                  来源：{transcriptQuery.data.source}
                  {transcriptQuery.data.timestamps_trusted ? ' · 时间戳可用于跳转' : ' · 这个来源没有可靠时间戳'}
                </p>
                <div className="flex flex-col">
                  {segments.map((segment, index) => (
                    <button
                      key={`${segment.start}-${index}`}
                      type="button"
                      disabled={!transcriptQuery.data?.timestamps_trusted}
                      onClick={() => onSeek(segment.start)}
                      className="lib-focus flex gap-2.5 border-b border-line py-2 text-left text-[12px] leading-relaxed text-ink-soft enabled:hover:bg-accent-soft disabled:cursor-default"
                    >
                      <span className="shrink-0 pt-0.5 text-[10px] tabular-nums text-accent">
                        {clock(segment.start)}
                      </span>
                      <span>{segment.text}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {tab === 'ask' && (
          <div>
            <p className="text-[11px] leading-relaxed text-muted">
              回答只依据这份内容的逐字稿，并标注可跳转的时间点。
            </p>

            <div className="mt-3 flex flex-col gap-2.5">
              {exchange.map((message, index) => (
                <div
                  key={index}
                  className={
                    message.role === 'user'
                      ? 'self-end rounded-lg bg-accent-soft px-3 py-2 text-[12px] text-ink'
                      : 'self-start rounded-lg bg-[#f6f7f3] px-3 py-2 text-[12px] leading-relaxed text-ink-soft'
                  }
                >
                  {message.content}
                </div>
              ))}
              {askMutation.isPending && (
                <span className="inline-flex items-center gap-1.5 text-[11px] text-muted">
                  <Loader2 className="h-3 w-3 animate-spin" /> 正在回答…
                </span>
              )}
            </div>

            {(citations.length > 0 || anchors.length > 0) && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {citations.map(citation => (
                  <button
                    key={`t-${citation.seconds}`}
                    type="button"
                    onClick={() => onSeek(citation.seconds)}
                    className="lib-focus rounded bg-accent-wash px-1.5 py-0.5 text-[10px] tabular-nums text-accent hover:bg-accent-soft"
                  >
                    {citation.label}
                  </button>
                ))}
                {anchors.map(anchor => (
                  <button
                    key={`b-${anchor.block_id}`}
                    type="button"
                    onClick={() => onJumpBlock?.(anchor.block_id)}
                    className="lib-focus rounded bg-accent-wash px-1.5 py-0.5 text-[10px] text-accent hover:bg-accent-soft"
                  >
                    {anchor.label} 段落
                  </button>
                ))}
              </div>
            )}

            <form
              className="mt-3 flex gap-1.5"
              onSubmit={event => {
                event.preventDefault()
                const text = question.trim()
                if (!text || askMutation.isPending) return
                setExchange(current => [...current, { role: 'user', content: text }])
                setCitations([])
                setAnchors([])
                setQuestion('')
                askMutation.mutate(text)
              }}
            >
              <input
                value={question}
                onChange={event => setQuestion(event.target.value)}
                placeholder="这份内容的重点是什么？"
                aria-label="关于这份内容的问题"
                maxLength={500}
                className="lib-focus min-w-0 flex-1 rounded-[var(--radius-control)] border border-line bg-[#fafcf8] px-2.5 py-2 text-[12px]"
              />
              <button
                type="submit"
                disabled={askMutation.isPending}
                className="lib-focus rounded-[var(--radius-control)] bg-accent px-3 py-2 text-[12px] font-medium text-white hover:bg-accent-strong disabled:opacity-60"
              >
                提问
              </button>
            </form>
          </div>
        )}
      </div>
    </section>
  )
}
