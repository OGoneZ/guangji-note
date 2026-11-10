import { useEffect, useId, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BookOpen,
  Check,
  ChevronDown,
  ListOrdered,
  Loader2,
  MessageCircle,
  Pencil,
  ScrollText,
  Settings2,
  Sparkles,
} from 'lucide-react'
import toast from 'react-hot-toast'
import LibrarySelect from '@/components/library/LibrarySelect'
import ReadError from '@/components/library/ReadError'
import ConfigureServiceLink from '@/components/library/ConfigureServiceLink'
import Markdown from '@/components/Markdown'
import { BLOCK_SCHEME, SEEK_SCHEME, linkifyCitations } from '@/lib/markdown'
import type { ContentItemDetail } from '@/types/library'
import {
  askItem,
  clearAskTurns,
  getChapters,
  getNote,
  getTranscript,
  listAskTurns,
  listNotes,
  listJobs,
  renameTranscriptSpeaker,
  setDefaultNote,
  startNote,
  startTranscript,
} from '@/services/library'

type Tab = 'note' | 'transcript' | 'chapters' | 'ask'

interface InsightPanelProps {
  layout?: 'reader' | 'sidebar'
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

/** 逐字稿来源的面向用户叫法；未收录的引擎名原样展示。 */
const SOURCE_LABEL: Record<string, string> = {
  'platform-subtitles': '平台自带字幕',
  'remote-asr': '语音识别',
  'fast-whisper': '本地语音识别（fast-whisper）',
  'mlx-whisper': '本地语音识别（mlx-whisper）',
  bcut: '必剪语音识别',
  kuaishou: '快手语音识别',
}

export default function InsightPanel({
  item,
  onSeek,
  onJumpBlock,
  layout = 'sidebar',
}: InsightPanelProps) {
  const queryClient = useQueryClient()
  const [tab, setTab] = useState<Tab>('note')
  const panelId = useId()
  const changeTab = (next: Tab) => {
    setTab(next)
    if (layout === 'reader') {
      document.getElementById('content-reading')?.scrollIntoView({ block: 'start' })
    }
  }
  const [versionId, setVersionId] = useState('')
  const [question, setQuestion] = useState('')
  // The question currently waiting on the model; the answer itself is stored
  // server-side once it exists.
  const [pendingQuestion, setPendingQuestion] = useState('')

  const notePending = PENDING.includes(item.note_status)
  const transcriptPending = PENDING.includes(item.transcript_status)

  const notesQuery = useQuery({
    queryKey: ['library', 'notes', item.id],
    queryFn: () => listNotes(item.id),
    refetchInterval: notePending ? 2500 : false,
  })

  const jobsQuery = useQuery({
    queryKey: ['library', 'jobs', item.id],
    queryFn: () => listJobs(item.id),
  })
  const failedNoteJob = (Array.isArray(jobsQuery.data) ? jobsQuery.data : []).some(
    job => job.kind === 'note' && ['failed', 'canceled'].includes(job.status)
  )
  const versions = notesQuery.data ?? []
  const defaultVersionId = versions.find(version => version.is_default)?.id
  const activeVersion =
    versions.find(version => version.id === versionId) ??
    versions.find(version => version.id === defaultVersionId) ??
    versions[0]
  const activeVersionId = activeVersion?.id ?? ''
  const defaultNoteMutation = useMutation({
    mutationFn: (id: string) => setDefaultNote(item.id, id),
    onSuccess: data => {
      queryClient.setQueryData(['library', 'notes', item.id], data)
      toast.success('已设为默认版本')
    },
    onError: (error: { msg?: string }) => toast.error(error?.msg || '无法设置默认版本'),
  })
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

  const transcriptError = transcriptQuery.error as { status?: number; code?: string } | null
  const transcriptMissing =
    transcriptError?.status === 404 &&
    ['transcript_missing', 'not_ready'].includes(transcriptError.code ?? '')

  useEffect(() => {
    if (!transcriptPending) {
      queryClient.invalidateQueries({ queryKey: ['library', 'transcript', item.id] })
    }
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

  const [speakerEdit, setSpeakerEdit] = useState<{
    id: string
    name: string
    revision: string
  } | null>(null)
  const renameSpeaker = useMutation({
    mutationFn: ({ id, name, revision }: { id: string; name: string; revision: string }) =>
      renameTranscriptSpeaker(item.id, id, name, revision),
    onSuccess: data => {
      queryClient.setQueryData(['library', 'transcript', item.id], data)
      setSpeakerEdit(null)
    },
    onError: (error: { msg?: string }) => toast.error(error?.msg || '发言人改名失败'),
  })
  const speakerEditorId = useId()
  const [speakerCount, setSpeakerCount] = useState('auto')
  const transcriptMutation = useMutation({
    mutationFn: (count?: number) => startTranscript(item.id, count),
    onMutate: () => setSpeakerEdit(null),
    onSuccess: () => {
      toast.success('已加入转写队列')
      queryClient.invalidateQueries({ queryKey: ['library'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '无法开始转写'),
  })

  const askTurnsQuery = useQuery({
    queryKey: ['library', 'ask', item.id],
    queryFn: () => listAskTurns(item.id),
    enabled: tab === 'ask',
    retry: false,
  })
  const turns = askTurnsQuery.data ?? []

  const askMutation = useMutation({
    mutationFn: (text: string) => askItem(item.id, text),
    onSuccess: (_data, text) => {
      setPendingQuestion(current => (current === text ? '' : current))
      queryClient.invalidateQueries({ queryKey: ['library', 'ask', item.id] })
    },
    onError: (err: { msg?: string }, text) => {
      // Nothing is stored when the model fails, so hand the question back
      // instead of discarding what the user just typed.
      setPendingQuestion(current => (current === text ? '' : current))
      setQuestion(text)
      toast.error(err?.msg || '问答失败，请稍后再试')
    },
  })

  const clearAskMutation = useMutation({
    mutationFn: () => clearAskTurns(item.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['library', 'ask', item.id] })
      toast.success('问答记录已清空')
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '无法清空问答记录'),
  })

  const segments = useMemo(() => transcriptQuery.data?.segments ?? [], [transcriptQuery.data])

  const tabs: { id: Tab; label: string; icon: typeof BookOpen }[] = [
    { id: 'note', label: 'AI 笔记', icon: BookOpen },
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
    <section
      className={layout === 'reader' ? 'min-w-0' : 'flex h-full min-h-0 min-w-0 flex-col'}
      aria-label="内容阅读区"
    >
      <div
        className={
          layout === 'reader' ? 'detail-reading-tabs bg-paper sticky z-[5] py-5' : 'shrink-0'
        }
      >
        <div className="flex items-center justify-between">
          <h2 className="text-ink text-[16px] font-semibold">
            {layout === 'reader' ? 'AI 笔记与逐字稿' : 'AI 内容助手'}
          </h2>
          <Sparkles className="text-muted h-4 w-4" aria-hidden="true" />
        </div>

        <div
          className="border-line mt-4 flex flex-wrap gap-1 border-b pb-2"
          role="tablist"
          aria-label="内容理解"
        >
          {tabs.map(entry => {
            const Icon = entry.icon
            const active = tab === entry.id
            return (
              <button
                key={entry.id}
                type="button"
                role="tab"
                id={`${panelId}-${entry.id}`}
                aria-controls={panelId}
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={() => changeTab(entry.id)}
                onKeyDown={event => {
                  const index = tabs.findIndex(candidate => candidate.id === entry.id)
                  const next =
                    event.key === 'ArrowRight'
                      ? (index + 1) % tabs.length
                      : event.key === 'ArrowLeft'
                        ? (index + tabs.length - 1) % tabs.length
                        : event.key === 'Home'
                          ? 0
                          : event.key === 'End'
                            ? tabs.length - 1
                            : -1
                  if (next < 0) return
                  event.preventDefault()
                  changeTab(tabs[next].id)
                  document
                    .getElementById(`${panelId}-${tabs[next].id}`)
                    ?.focus({ preventScroll: true })
                }}
                className={`lib-focus inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-[13px] ${
                  active
                    ? 'bg-accent-soft text-accent font-semibold'
                    : 'text-muted hover:bg-[#eef1eb]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {entry.label}
              </button>
            )
          })}
        </div>
      </div>
      <div
        id={panelId}
        role="tabpanel"
        aria-labelledby={`${panelId}-${tab}`}
        tabIndex={0}
        className={
          layout === 'reader'
            ? 'lib-reading-body mx-auto w-full max-w-[880px] pt-5'
            : 'lib-reading-body lib-scroll mt-4 min-h-0 min-w-0 flex-1 overflow-y-auto pr-2'
        }
      >
        {tab === 'note' && (
          <div>
            {noteMutation.isError && (
              <div role="alert" className="text-warn mb-3 text-sm">
                {(noteMutation.error as { msg?: string }).msg || '生成失败，请检查模型配置。'}
                <br />
                <ConfigureServiceLink />
              </div>
            )}
            {notePending && (
              <p className="text-info mb-3 inline-flex items-center gap-1.5 text-[11px]">
                <Loader2 className="h-3 w-3 animate-spin" />{' '}
                {item.note_status === 'queued'
                  ? item.kind === 'video' && item.transcript_status !== 'ready'
                    ? '等待转写完成后生成笔记…'
                    : '笔记已排队，等待开始…'
                  : '正在生成笔记…'}
              </p>
            )}

            {(notesQuery.isError || notesQuery.isPaused) && (
              <ReadError
                message="暂时无法读取笔记列表，已有笔记不会因此丢失。"
                retry={() => void notesQuery.refetch()}
                pending={notesQuery.isFetching}
              />
            )}
            {notesQuery.isPending && !notesQuery.isPaused && (
              <p role="status" className="text-muted text-sm">
                正在读取笔记列表…
              </p>
            )}
            {notesQuery.isSuccess && versions.length === 0 && !notePending && (
              <div>
                <p className="text-muted text-[12px] leading-relaxed">
                  {item.note_status === 'failed'
                    ? '上次生成没有成功。笔记失败不影响收藏与本地归档，可以单独重试。'
                    : '还没有 AI 笔记。生成时会自动准备所需正文或逐字稿。'}
                </p>
                {failedNoteJob ? (
                  <a
                    href="#processing-progress"
                    onClick={event => {
                      event.preventDefault()
                      document
                        .getElementById('processing-progress')
                        ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
                    }}
                    className="lib-focus text-accent mt-3 inline-block text-sm underline"
                  >
                    查看失败原因与重试
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() => noteMutation.mutate()}
                    disabled={noteMutation.isPending}
                    className="lib-focus bg-accent hover:bg-accent-strong mt-3 inline-flex items-center gap-1.5 rounded-[var(--radius-control)] px-3 py-1.5 text-[12px] font-medium text-white disabled:opacity-60"
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    {item.note_status === 'failed' ? '重试生成 AI 笔记' : '生成 AI 笔记'}
                  </button>
                )}
              </div>
            )}

            {versions.length > 0 && (
              <>
                <div className="text-muted mb-3 flex flex-wrap items-center gap-2 text-[10px]">
                  <details
                    className="group/versions relative w-[190px] max-w-full"
                    onBlur={event => {
                      if (!event.currentTarget.contains(event.relatedTarget))
                        event.currentTarget.open = false
                    }}
                    onKeyDown={event => {
                      if (event.key === 'Escape' && event.currentTarget.open) {
                        event.stopPropagation()
                        event.currentTarget.open = false
                        event.currentTarget.querySelector('summary')?.focus()
                      }
                    }}
                  >
                    <summary className="lib-focus text-ink hover:bg-accent-soft flex h-8 cursor-pointer list-none items-center justify-between gap-2 rounded-[var(--radius-control)] px-2 text-xs [&::-webkit-details-marker]:hidden">
                      <span className="truncate">
                        {activeVersion?.is_default
                          ? '默认 · '
                          : activeVersion === versions[0]
                            ? '最新 · '
                            : ''}
                        {(activeVersion?.created_at ?? '').slice(5, 16).replace('T', ' ')}
                      </span>
                      <ChevronDown
                        className="text-muted size-4 shrink-0 group-open/versions:rotate-180"
                        aria-hidden="true"
                      />
                    </summary>
                    <div className="border-line bg-paper absolute top-full left-0 z-20 mt-1 w-full rounded-[11px] border p-1.5 shadow-lg">
                      <p className="text-muted px-2.5 py-1.5 text-[10px]">笔记版本</p>
                      <div className="max-h-56 overflow-y-auto">
                        {versions.map((version, index) => (
                          <button
                            key={version.id}
                            type="button"
                            aria-pressed={version.id === activeVersionId}
                            onClick={() => setVersionId(version.id)}
                            className="lib-focus text-ink-soft hover:bg-accent-soft aria-pressed:bg-accent-wash flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs"
                          >
                            <span className="min-w-0">
                              <span className="block">
                                {version.is_default ? '默认 · ' : index === 0 ? '最新 · ' : ''}
                                {(version.created_at ?? '').slice(5, 16).replace('T', ' ')}
                              </span>
                              {version.model_name && (
                                <span className="text-muted block truncate text-[10px]">
                                  {version.model_name}
                                </span>
                              )}
                            </span>
                            {version.id === activeVersionId && (
                              <Check className="text-accent size-3.5 shrink-0" aria-hidden="true" />
                            )}
                          </button>
                        ))}
                      </div>
                      <div className="border-line mt-1 border-t pt-1">
                        <button
                          type="button"
                          aria-disabled={activeVersion?.is_default || defaultNoteMutation.isPending}
                          onClick={() => {
                            if (!activeVersion?.is_default && !defaultNoteMutation.isPending) {
                              defaultNoteMutation.mutate(activeVersionId)
                            }
                          }}
                          className="lib-focus text-accent hover:bg-accent-soft aria-disabled:text-muted w-full rounded-md px-2.5 py-2 text-left text-xs font-medium aria-disabled:hover:bg-transparent"
                        >
                          {defaultNoteMutation.isPending
                            ? '保存中…'
                            : activeVersion?.is_default
                              ? '已设为默认'
                              : '设为默认'}
                        </button>
                      </div>
                    </div>
                  </details>
                  <span>{versions.length} 个版本</span>
                  <button
                    type="button"
                    onClick={() => noteMutation.mutate()}
                    disabled={noteMutation.isPending}
                    className="lib-focus border-line text-ink-soft hover:bg-accent-soft ml-auto rounded border px-2 py-1 text-[10px]"
                  >
                    生成新的 AI 笔记
                  </button>
                </div>
                {(noteQuery.isError || noteQuery.isPaused) && (
                  <ReadError
                    message={
                      (noteQuery.error as { status?: number } | null)?.status === 404
                        ? '这个笔记版本暂不可用，请重新读取或选择其他版本。'
                        : '暂时无法读取笔记正文，请重试。'
                    }
                    retry={() => {
                      void noteQuery.refetch()
                      void notesQuery.refetch()
                    }}
                    pending={noteQuery.isFetching}
                  />
                )}
                <div className="prose-note text-ink-soft text-[16px] leading-[1.9]">
                  {noteQuery.data && <Markdown>{noteQuery.data.content}</Markdown>}
                  {noteQuery.isPending && !noteQuery.isPaused && (
                    <p role="status" className="text-muted text-sm">
                      正在读取笔记正文…
                    </p>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {tab === 'chapters' && (
          <div>
            {(chaptersQuery.isError || chaptersQuery.isPaused) && (
              <ReadError
                message="暂时无法读取章节，请重试。"
                retry={() => void chaptersQuery.refetch()}
                pending={chaptersQuery.isFetching}
              />
            )}
            {chaptersQuery.isPending && !chaptersQuery.isPaused && (
              <p role="status" className="text-muted text-sm">
                正在读取章节…
              </p>
            )}
            {chaptersQuery.isSuccess && chaptersQuery.data?.length === 0 && (
              <p className="text-muted text-[12px] leading-relaxed">
                还没有可跳转的章节。章节来自带时间戳的转写，没有可靠时间戳时不会显示。
              </p>
            )}
            <div className="flex flex-col">
              {(chaptersQuery.data ?? []).map(chapter => (
                <button
                  key={`${chapter.start}-${chapter.title}`}
                  type="button"
                  onClick={() => onSeek(chapter.start)}
                  className="lib-focus border-line text-ink-soft hover:bg-accent-soft flex min-w-0 gap-4 border-b py-3 text-left text-[15px] leading-relaxed"
                >
                  <span className="text-accent shrink-0 pt-0.5 text-[10px] tabular-nums">
                    {clock(chapter.start)}
                  </span>
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{chapter.title}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {tab === 'transcript' && (
          <div>
            {transcriptMutation.isError && (
              <div role="alert" className="text-warn mb-3 text-sm">
                {(transcriptMutation.error as { msg?: string }).msg || '转写失败，请检查语音服务。'}
                <br />
                <ConfigureServiceLink section="transcriber" />
              </div>
            )}
            {transcriptQuery.isPending && !transcriptQuery.isPaused && (
              <p role="status" className="text-muted text-sm">
                正在读取逐字稿…
              </p>
            )}
            {((transcriptQuery.isError && !transcriptMissing) || transcriptQuery.isPaused) && (
              <ReadError
                message="暂时无法读取逐字稿，请重试。"
                retry={() => void transcriptQuery.refetch()}
                pending={transcriptQuery.isFetching}
              />
            )}

            {transcriptMissing && !transcriptQuery.data && (
              <div>
                <p className="text-muted text-[12px] leading-relaxed">
                  还没有可用的逐字稿。优先使用平台字幕，没有字幕时会自动准备音频并转写。
                </p>
                <button
                  type="button"
                  onClick={() => transcriptMutation.mutate()}
                  disabled={transcriptMutation.isPending || transcriptPending}
                  className="lib-focus bg-accent hover:bg-accent-strong mt-3 rounded-[var(--radius-control)] px-3 py-1.5 text-[12px] font-medium text-white disabled:opacity-60"
                >
                  {transcriptPending ? '正在转写…' : '生成逐字稿'}
                </button>
              </div>
            )}

            {transcriptQuery.data && (
              <>
                <div className="border-line mb-2 border-b pb-3">
                  <p className="text-muted text-[11px]">
                    {SOURCE_LABEL[transcriptQuery.data.source] ?? transcriptQuery.data.source}
                    {transcriptQuery.data.timestamps_trusted
                      ? ' · 点击时间可跳转'
                      : ' · 无可靠时间戳'}
                  </p>
                  {transcriptQuery.data.source === 'remote-asr' && (
                    <details className="mt-1">
                      <summary className="lib-focus text-muted hover:text-accent inline-flex cursor-pointer list-none items-center gap-1.5 rounded-[var(--radius-control)] py-1 text-[11px] [&::-webkit-details-marker]:hidden">
                        <Settings2 className="size-3.5" aria-hidden="true" />
                        说话人识别选项
                      </summary>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-muted text-[11px]">发言人数</span>
                        <LibrarySelect
                          variant="filter"
                          ariaLabel="发言人数"
                          value={speakerCount}
                          onChange={setSpeakerCount}
                          options={[
                            { value: 'auto', label: '自动识别' },
                            ...Array.from({ length: 12 }, (_, index) => ({
                              value: String(index + 1),
                              label: `${index + 1} 人`,
                            })),
                          ]}
                        />
                        <button
                          type="button"
                          className="lib-focus text-accent hover:bg-accent-soft rounded-[var(--radius-control)] px-2 py-1.5 text-xs disabled:opacity-60"
                          disabled={
                            transcriptPending ||
                            transcriptMutation.isPending ||
                            renameSpeaker.isPending
                          }
                          onClick={() =>
                            transcriptMutation.mutate(
                              speakerCount === 'auto' ? undefined : Number(speakerCount)
                            )
                          }
                        >
                          {transcriptPending ? '处理中…' : '重新转写'}
                        </button>
                        <p className="text-muted w-full text-[11px]">
                          重新生成逐字稿；如语音服务已启用说话人区分，将使用所选人数。
                        </p>
                        {segments.some(segment => segment.speaker_name) && (
                          <p className="text-muted w-full text-[11px]">
                            重新转写会更新逐字稿，可能改变发言者编号，届时需要重新命名。
                          </p>
                        )}
                      </div>
                    </details>
                  )}
                  {segments.some(segment => segment.speaker) && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="text-muted mr-1 text-[11px]">发言人</span>
                      {[
                        ...new Map(
                          segments.flatMap(segment =>
                            segment.speaker
                              ? [[segment.speaker, segment.speaker_name ?? ''] as const]
                              : []
                          )
                        ),
                      ].map(([id, name]) => (
                        <button
                          key={id}
                          type="button"
                          aria-label={`编辑${name || `发言者 ${id}`}的名称`}
                          aria-expanded={speakerEdit?.id === id}
                          aria-controls={speakerEdit?.id === id ? speakerEditorId : undefined}
                          className="lib-focus bg-accent-soft text-accent hover:bg-accent-wash aria-expanded:bg-accent-wash inline-flex min-w-0 items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs transition-colors disabled:opacity-60"
                          disabled={
                            transcriptPending ||
                            transcriptMutation.isPending ||
                            renameSpeaker.isPending
                          }
                          onClick={() =>
                            setSpeakerEdit(
                              speakerEdit?.id === id
                                ? null
                                : { id, name, revision: transcriptQuery.data!.revision }
                            )
                          }
                        >
                          <span className="truncate">{name || `发言者 ${id}`}</span>
                          <Pencil className="size-3 shrink-0" aria-hidden="true" />
                        </button>
                      ))}
                    </div>
                  )}
                  {speakerEdit && !transcriptPending && (
                    <form
                      id={speakerEditorId}
                      className="border-line bg-paper mt-2 grid w-full max-w-sm gap-2 rounded-[var(--radius-control)] border p-3"
                      onSubmit={event => {
                        event.preventDefault()
                        renameSpeaker.mutate(speakerEdit)
                      }}
                    >
                      <label
                        htmlFor={`${speakerEditorId}-name`}
                        className="text-ink-soft text-xs font-medium"
                      >
                        发言者 {speakerEdit.id} 的显示名称
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          id={`${speakerEditorId}-name`}
                          key={speakerEdit.id}
                          autoFocus
                          maxLength={40}
                          placeholder="输入姓名或角色"
                          aria-describedby={`${speakerEditorId}-hint`}
                          className="lib-focus border-line bg-paper text-ink placeholder:text-muted h-8 min-w-[9rem] flex-1 rounded-[var(--radius-control)] border px-2.5 text-xs"
                          value={speakerEdit.name}
                          disabled={renameSpeaker.isPending}
                          onChange={event =>
                            setSpeakerEdit({ ...speakerEdit, name: event.target.value })
                          }
                        />
                        <div className="ml-auto flex items-center gap-1">
                          <button
                            type="button"
                            disabled={renameSpeaker.isPending}
                            onClick={() => setSpeakerEdit(null)}
                            className="lib-focus text-ink-soft hover:bg-accent-soft rounded-[var(--radius-control)] px-2.5 py-1.5 text-xs disabled:opacity-60"
                          >
                            取消
                          </button>
                          <button
                            type="submit"
                            disabled={renameSpeaker.isPending}
                            className="lib-focus bg-accent hover:bg-accent-strong rounded-[var(--radius-control)] px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-60"
                          >
                            {renameSpeaker.isPending ? '保存中…' : '保存'}
                          </button>
                        </div>
                      </div>
                      <p id={`${speakerEditorId}-hint`} className="text-muted text-[11px]">
                        留空可恢复默认编号。
                      </p>
                    </form>
                  )}
                </div>
                <div className="flex min-w-0 flex-col">
                  {segments.length === 0 && (
                    <p className="text-[16px] leading-[1.9] whitespace-pre-wrap">
                      {transcriptQuery.data.full_text}
                    </p>
                  )}
                  {segments.map((segment, index) => (
                    <button
                      key={`${segment.start}-${index}`}
                      type="button"
                      disabled={!transcriptQuery.data?.timestamps_trusted}
                      onClick={() => onSeek(segment.start)}
                      className="lib-focus border-line text-ink-soft enabled:hover:bg-accent-soft flex min-w-0 gap-4 border-b py-3 text-left text-[16px] leading-[1.9] disabled:cursor-default"
                    >
                      <span className="text-accent shrink-0 pt-0.5 text-[10px] tabular-nums">
                        {clock(segment.start)}
                      </span>
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere] whitespace-pre-wrap">
                        {segment.speaker && (
                          <span className="text-accent mr-2 text-xs">
                            {segment.speaker_name || `发言者 ${segment.speaker}`}
                          </span>
                        )}
                        {segment.text}
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {tab === 'ask' && (
          <div>
            {askMutation.isError && (
              <div role="alert" className="text-warn mb-3 text-sm">
                {(askMutation.error as { msg?: string }).msg || '问答失败，请检查模型配置。'}
                <br />
                <ConfigureServiceLink />
              </div>
            )}
            <div className="flex items-start justify-between gap-3">
              <p className="text-muted text-[11px] leading-relaxed">
                回答只依据这份内容的逐字稿，并标注可跳转的时间点。问答记录会保存在本地。
              </p>
              {turns.length > 0 && (
                <button
                  type="button"
                  onClick={() => clearAskMutation.mutate()}
                  disabled={clearAskMutation.isPending}
                  className="lib-focus border-line text-muted hover:text-warn shrink-0 rounded border px-2 py-1 text-[10px] disabled:opacity-60"
                >
                  {clearAskMutation.isPending ? '清空中…' : '清空记录'}
                </button>
              )}
            </div>

            <div className="mt-3 flex flex-col gap-2.5">
              {askTurnsQuery.isPending && !askTurnsQuery.isPaused && (
                <p role="status" className="text-muted text-sm">
                  正在读取问答记录…
                </p>
              )}
              {askTurnsQuery.isSuccess && turns.length === 0 && !pendingQuestion && (
                <p className="text-muted text-[12px] leading-relaxed">
                  还没有提问。可以问它讲了什么、某个结论的依据，或者让它把一段内容用更简单的话解释一遍。
                </p>
              )}
              {turns.map(turn =>
                turn.role === 'user' ? (
                  <div
                    key={turn.id}
                    className="bg-accent-soft text-ink max-w-full self-end rounded-lg px-3 py-2 text-[12px] whitespace-pre-wrap"
                  >
                    {turn.content}
                  </div>
                ) : (
                  <div
                    key={turn.id}
                    className="max-w-full self-start rounded-lg bg-[#f6f7f3] px-3 py-2"
                  >
                    {/*
                     * The citation belongs to the sentence it supports, so the
                     * answer's own [mm:ss] is the control. A separate chip row
                     * forced the reader to map a label back onto the text.
                     */}
                    <Markdown
                      className="prose-note text-ink-soft text-[13px] leading-[1.85]"
                      onAnchor={href => {
                        if (href.startsWith(SEEK_SCHEME))
                          onSeek(Number(href.slice(SEEK_SCHEME.length)))
                        else if (href.startsWith(BLOCK_SCHEME)) {
                          onJumpBlock?.(href.slice(BLOCK_SCHEME.length))
                        }
                      }}
                    >
                      {linkifyCitations(turn.content, turn.anchors)}
                    </Markdown>
                  </div>
                )
              )}
              {pendingQuestion && (
                <div className="bg-accent-soft text-ink max-w-full self-end rounded-lg px-3 py-2 text-[12px] whitespace-pre-wrap">
                  {pendingQuestion}
                </div>
              )}
              {askMutation.isPending && (
                <span className="text-muted inline-flex items-center gap-1.5 text-[11px]">
                  <Loader2 className="h-3 w-3 animate-spin" /> 正在回答…
                </span>
              )}
              {(askTurnsQuery.isError || askTurnsQuery.isPaused) && (
                <ReadError
                  message="暂时无法读取问答记录，请重试。"
                  retry={() => void askTurnsQuery.refetch()}
                  pending={askTurnsQuery.isFetching}
                />
              )}
            </div>

            <form
              className="mt-3 flex gap-1.5"
              onSubmit={event => {
                event.preventDefault()
                const text = question.trim()
                if (!text || askMutation.isPending || !askTurnsQuery.isSuccess) return
                setQuestion('')
                setPendingQuestion(text)
                askMutation.mutate(text)
              }}
            >
              <input
                value={question}
                onChange={event => setQuestion(event.target.value)}
                placeholder="这份内容的重点是什么？"
                aria-label="关于这份内容的问题"
                maxLength={500}
                className="lib-focus border-line min-w-0 flex-1 rounded-[var(--radius-control)] border bg-[#fafcf8] px-2.5 py-2 text-[12px]"
              />
              <button
                type="submit"
                disabled={askMutation.isPending || !askTurnsQuery.isSuccess}
                className="lib-focus bg-accent hover:bg-accent-strong rounded-[var(--radius-control)] px-3 py-2 text-[12px] font-medium text-white disabled:opacity-60"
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
