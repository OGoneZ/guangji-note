import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, Check, ChevronDown, Clock3, Loader2, RotateCcw } from 'lucide-react'
import toast from 'react-hot-toast'
import ConfigureServiceLink from '@/components/library/ConfigureServiceLink'
import { listJobs, retryJob } from '@/services/library'
import type { ContentItemDetail } from '@/types/library'
import { processingStage, processingError, processingPercent } from '@/lib/processing'

const KINDS = [
  { kind: 'archive', title: '保存本地副本', field: 'archive_status' },
  { kind: 'transcript', title: '字幕 / 语音转写', field: 'transcript_status' },
  { kind: 'note', title: '生成 AI 笔记', field: 'note_status' },
] as const
const active = (status: string) => ['queued', 'running', 'verifying'].includes(status)
const size = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`
function elapsed(start: string | null | undefined, end: string | null | undefined, now: number) {
  if (!start) return ''
  const seconds = Math.max(
    0,
    Math.floor(((end ? Date.parse(end) : now) - Date.parse(start)) / 1000)
  )
  return seconds >= 60 ? `${Math.floor(seconds / 60)}分${seconds % 60}秒` : `${seconds}秒`
}

export default function ProcessingPanel({ item }: { item: ContentItemDetail }) {
  const client = useQueryClient()
  const [expanded, setExpanded] = useState(false)
  const [now, setNow] = useState(Date.now)
  const pendingItem = KINDS.some(entry => active(item[entry.field]))
  const jobs = useQuery({
    queryKey: ['library', 'jobs', item.id],
    queryFn: () => listJobs(item.id),
    refetchInterval: query =>
      pendingItem ||
      (Array.isArray(query.state.data) && query.state.data.some(job => active(job.status)))
        ? 1500
        : false,
  })
  const retry = useMutation({
    mutationFn: retryJob,
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ['library'] })
      toast.success('已重新排队，将继续处理')
    },
    onError: (error: { msg?: string }) => toast.error(error.msg || '无法重试，请稍后再试'),
  })
  const records = Array.isArray(jobs.data) ? jobs.data : []
  const entries = KINDS.map(entry => {
    const job = records.find(candidate => candidate.kind === entry.kind)
    // The item may already have a newer successful version than an old failed job.
    const status =
      item[entry.field] === 'ready' && job && !active(job.status)
        ? 'ready'
        : (job?.status ?? item[entry.field])
    return { ...entry, job, status }
  }).filter(entry => entry.status !== 'none')
  const working = pendingItem || entries.some(entry => active(entry.status))
  const failed = entries.some(entry => entry.status === 'failed' || entry.status === 'missing')
  const done = entries.filter(entry => entry.status === 'ready').length

  useEffect(() => {
    if (!working) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [working])

  if (!entries.length && !jobs.isError) return null
  const detailed = working || failed || expanded
  return (
    <section
      id="processing-progress"
      aria-label="内容处理进度"
      className={`min-w-0 rounded-xl border p-4 sm:p-5 ${failed ? 'border-[#e4c7b6] bg-[#fffaf6]' : 'border-line bg-paper'}`}
    >
      <div className="flex flex-wrap items-center gap-3">
        {failed ? (
          <AlertCircle className="text-warn h-5 w-5" />
        ) : working ? (
          <Loader2 className="text-accent h-5 w-5 animate-spin" />
        ) : (
          <Check className="text-accent h-5 w-5" />
        )}
        <div className="min-w-0 flex-1" role="status" aria-live="polite">
          <h2 className="text-ink text-[15px] font-semibold">
            {failed
              ? working
                ? '部分任务失败，其他任务仍在处理'
                : '处理未全部完成'
              : working
                ? '正在处理这份收藏'
                : '内容处理完成'}
          </h2>
          <p className="text-muted mt-1 text-[12px] leading-relaxed">
            {done}/{entries.length} 项已完成
            {/* 归档完成后不再补一句「副本已保存」：视频说「可播放」、文章并不可播放，
                同一句话在两种内容上必然有一个是错的。进度本身已经说完了。 */}
            {item.archive_status === 'ready' ? null : ' · 收藏已保存，关闭页面不影响后台处理'}
          </p>
        </div>
        {!working && !failed && (
          <button
            type="button"
            onClick={() => setExpanded(value => !value)}
            aria-expanded={expanded}
            className="lib-focus text-accent inline-flex items-center gap-1 rounded px-2 py-1 text-[12px]"
          >
            处理记录
            <ChevronDown className={`h-3 w-3 ${expanded ? 'rotate-180' : ''}`} />
          </button>
        )}
      </div>
      {jobs.isError && (
        <p role="alert" className="text-warn mt-3 text-[12px]">
          暂时无法读取任务进度，状态可能尚未更新。
          <button type="button" onClick={() => jobs.refetch()} className="ml-2 underline">
            重新连接
          </button>
        </p>
      )}
      {detailed && (
        <ol className="mt-4 grid min-w-0 gap-3 lg:grid-cols-3">
          {entries.map(entry => {
            const job = entry.job
            const running = active(entry.status)
            const isFailed = ['failed', 'missing'].includes(entry.status)
            const progress = job?.progress
            const downloadSpeed = job?.stage === 'downloading' ? progress?.speed : undefined
            const waitingForTranscript =
              entry.kind === 'note' &&
              entry.status === 'queued' &&
              item.kind === 'video' &&
              item.transcript_status !== 'ready'
            const percent = processingPercent(job)
            return (
              <li key={entry.kind} className="border-line bg-paper min-w-0 rounded-lg border p-3.5">
                <div className="text-ink flex items-center gap-2 text-[13px] font-medium">
                  {entry.status === 'ready' ? (
                    <Check className="text-accent h-4 w-4" />
                  ) : isFailed ? (
                    <AlertCircle className="text-warn h-4 w-4" />
                  ) : running && entry.status !== 'queued' ? (
                    <Loader2 className="text-accent h-4 w-4 animate-spin" />
                  ) : (
                    <Clock3 className="text-muted h-4 w-4" />
                  )}
                  {entry.title}
                  <span
                    className={`ml-auto shrink-0 text-[11px] ${isFailed ? 'text-warn' : 'text-muted'}`}
                  >
                    {entry.status === 'ready'
                      ? '已完成'
                      : isFailed
                        ? '失败'
                        : entry.status === 'queued'
                          ? '排队中'
                          : entry.status === 'canceled'
                            ? '已取消'
                            : '进行中'}
                  </span>
                </div>
                <p className="text-ink-soft mt-2 text-[12px]">
                  {entry.status === 'ready'
                    ? '已完成并保存'
                    : job
                      ? (processingStage(
                          waitingForTranscript
                            ? 'waiting_dependencies'
                            : isFailed
                              ? (progress?.stage ?? job.stage)
                              : job.stage,
                          progress
                        ) ?? '正在处理')
                      : entry.status === 'queued'
                        ? '等待开始'
                        : '正在同步处理状态'}
                </p>
                {running && (
                  <>
                    <progress
                      aria-label={`${entry.title}进度`}
                      max={100}
                      value={entry.status === 'queued' ? 0 : percent}
                      className="processing-progress mt-3 h-1.5 w-full"
                    />
                    <div className="text-muted mt-2 flex flex-wrap justify-between gap-1 text-[11px] tabular-nums">
                      <span>
                        {job?.stage === 'downloading' && progress?.downloaded_bytes
                          ? `${size(progress.downloaded_bytes)}${progress.total_bytes ? ` / ${size(progress.total_bytes)}` : ''}`
                          : job?.stage === 'transcribing' && progress?.total_seconds
                            ? `已识别 ${Math.floor(progress.completed_seconds ?? 0)} / ${Math.floor(progress.total_seconds)} 秒音频`
                            : progress?.stage === job?.stage
                              ? progress?.message
                              : waitingForTranscript
                                ? '逐字稿完成后会自动开始生成笔记'
                                : '后台处理中，完成后会自动更新'}
                      </span>
                      {percent !== undefined && (
                        <span>
                          {percent.toFixed(0)}%
                          {job?.stage === 'downloading'
                            ? '（当前文件）'
                            : job?.stage === 'transcribing'
                              ? '（音频识别）'
                              : ''}
                        </span>
                      )}
                    </div>
                    {!!downloadSpeed && (
                      <p className="text-muted mt-1 text-[11px] tabular-nums">
                        {Math.round(downloadSpeed / 1024)} KB/s
                        {progress?.eta != null && ` · 当前文件剩余约 ${Math.ceil(progress.eta)} 秒`}
                      </p>
                    )}
                  </>
                )}
                {job?.started_at && (
                  <p className="text-muted mt-2 text-[11px] tabular-nums">
                    {running ? '已用时' : '用时'} {elapsed(job.started_at, job.finished_at, now)}
                  </p>
                )}
                {isFailed && progress?.total_seconds && (
                  <p className="text-muted mt-2 text-[11px]">
                    已识别 {Math.floor(progress.completed_seconds ?? 0)} /{' '}
                    {Math.floor(progress.total_seconds)} 秒音频
                  </p>
                )}
                {isFailed && job?.error_message && (
                  <p
                    role="alert"
                    className="text-warn mt-3 text-[12px] leading-relaxed break-words"
                  >
                    {processingError(job.error_message)}
                  </p>
                )}
                {isFailed && (
                  <div>
                    <ConfigureServiceLink
                      section={
                        entry.kind === 'transcript'
                          ? 'transcriber'
                          : entry.kind === 'archive'
                            ? 'platforms'
                            : ['dependency_failed', 'transcript_required'].includes(
                                  job?.error_code ?? ''
                                )
                              ? 'transcriber'
                              : 'ai'
                      }
                    />
                  </div>
                )}
                {job && ['failed', 'canceled'].includes(entry.status) && (
                  <button
                    type="button"
                    onClick={() => retry.mutate(job.id)}
                    disabled={retry.isPending || job.attempts >= job.max_attempts}
                    className="lib-focus border-line text-accent hover:bg-accent-soft mt-3 inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[12px] disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {job.attempts >= job.max_attempts
                      ? '已达重试次数上限'
                      : entry.kind === 'note' &&
                          ['dependency_failed', 'transcript_required'].includes(job.error_code)
                        ? '重试转写并生成笔记'
                        : `重试${entry.kind === 'archive' ? '保存副本' : entry.kind === 'transcript' ? '转写' : '生成 AI 笔记'}`}
                  </button>
                )}
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
