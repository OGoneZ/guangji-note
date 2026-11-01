import { useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Loader2, RotateCcw, XCircle } from 'lucide-react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { cancelJob, listJobs, retryJob } from '@/services/library'
import type { ArchiveJob } from '@/services/library'
import { PROCESSING_STAGES, processingError } from '@/lib/processing'

const KIND_LABEL: Record<string, string> = {
  archive: '归档',
  transcript: '转写',
  note: '笔记',
}

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中',
  running: '进行中',
  ready: '已完成',
  failed: '失败',
  canceled: '已取消',
}

const STAGE_LABEL = PROCESSING_STAGES

const ACTIVE = ['queued', 'running', 'verifying']

export default function QueuePage() {
  const queryClient = useQueryClient()

  const jobsQuery = useQuery({
    queryKey: ['library', 'jobs'],
    queryFn: () => listJobs(),
    refetchInterval: query =>
      (query.state.data ?? []).some(job => ACTIVE.includes(job.status)) ? 2000 : 15000,
  })

  const cancel = useMutation({
    mutationFn: cancelJob,
    onSuccess: () => {
      toast.success('已请求取消')
      queryClient.invalidateQueries({ queryKey: ['library'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '取消失败'),
  })

  const retry = useMutation({
    mutationFn: retryJob,
    onSuccess: () => {
      toast.success('已重新排队')
      queryClient.invalidateQueries({ queryKey: ['library'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '重试失败'),
  })

  const jobs = useMemo(() => jobsQuery.data ?? [], [jobsQuery.data])
  const counts = useMemo(() => {
    const active = jobs.filter(job => ACTIVE.includes(job.status)).length
    return {
      active,
      failed: jobs.filter(job => job.status === 'failed').length,
      total: jobs.length,
    }
  }, [jobs])

  return (
    <div className="lib-scroll bg-canvas text-ink h-screen overflow-y-auto">
      <header className="border-line bg-canvas/95 sticky top-0 z-10 flex items-center gap-3 border-b px-6 py-3 backdrop-blur">
        <Link
          to="/"
          className="lib-focus text-ink-soft hover:bg-accent-soft inline-flex items-center gap-2 rounded-md px-2 py-1.5 text-[12px]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          返回收藏库
        </Link>
        <span className="text-muted ml-auto text-[11px]">
          进行中 {counts.active} · 失败 {counts.failed} · 共 {counts.total}
        </span>
      </header>

      <div className="mx-auto w-full max-w-[980px] px-6 py-7">
        <span className="text-accent text-[11px] font-semibold tracking-[2px]">QUEUE</span>
        <h1 className="mt-1.5 text-[28px] font-semibold tracking-[-0.5px]">处理队列</h1>
        <p className="text-muted mt-1 text-[12px]">
          归档、转写、笔记各自独立排队。取消只停止这一项，不会影响已经保存的收藏。
        </p>

        {jobsQuery.isPending ? (
          <div className="text-muted mt-8 flex items-center gap-2 text-[12px]">
            <Loader2 className="h-4 w-4 animate-spin" /> 正在读取任务…
          </div>
        ) : jobs.length === 0 ? (
          <p className="border-line bg-paper text-muted mt-8 rounded-[var(--radius-card)] border border-dashed px-5 py-10 text-center text-[12px]">
            队列是空的。收集内容时勾选「保存本地副本」或「AI 笔记」就会出现在这里。
          </p>
        ) : (
          <ul className="mt-6 flex flex-col gap-2">
            {jobs.map(job => {
              const active = ACTIVE.includes(job.status)
              return (
                <li
                  key={job.id}
                  className="border-line bg-paper rounded-[var(--radius-card)] border p-4"
                >
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="bg-accent-soft text-accent rounded px-1.5 py-0.5 text-[10px]">
                      {KIND_LABEL[job.kind] ?? job.kind}
                    </span>
                    <StatusChip status={job.status} />
                    <span className="text-ink-soft text-[12px]">
                      {STAGE_LABEL[job.stage] ?? job.stage ?? ''}
                    </span>
                    <span className="text-muted ml-auto text-[10px] tabular-nums">
                      第 {job.attempts}/{job.max_attempts} 次 ·{' '}
                      {(job.created_at ?? '').slice(5, 16).replace('T', ' ')}
                    </span>
                  </div>

                  {job.error_message && (
                    <p className="text-warn mt-2 rounded bg-[#f7ece6] px-2.5 py-1.5 text-[11px] leading-relaxed">
                      {job.error_code ? `${job.error_code}：` : ''}
                      {processingError(job.error_message)}
                    </p>
                  )}

                  <div className="mt-2.5 flex items-center gap-2">
                    <Link
                      to={`/items/${job.item_id}`}
                      className="lib-focus text-accent text-[11px] hover:underline"
                    >
                      查看内容
                    </Link>
                    {active && (
                      <button
                        type="button"
                        onClick={() => cancel.mutate(job.id)}
                        disabled={cancel.isPending || job.cancel_requested}
                        className="lib-focus border-line text-ink-soft hover:text-warn ml-auto inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] hover:bg-[#f7ece6] disabled:opacity-50"
                      >
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        {job.cancel_requested ? '正在取消…' : '取消'}
                      </button>
                    )}
                    {(job.status === 'failed' || job.status === 'canceled') && (
                      <button
                        type="button"
                        onClick={() => retry.mutate(job.id)}
                        disabled={retry.isPending}
                        className="lib-focus border-line text-ink-soft hover:bg-accent-soft ml-auto inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] disabled:opacity-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        重试
                      </button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}

function StatusChip({ status }: { status: ArchiveJob['status'] }) {
  const tone =
    status === 'ready'
      ? 'bg-accent-soft text-accent'
      : status === 'failed'
        ? 'bg-[#f7ece6] text-warn'
        : status === 'canceled'
          ? 'bg-[#eef1eb] text-muted'
          : 'bg-[#eef2f6] text-info'
  return (
    <span className={`rounded px-1.5 py-0.5 text-[10px] ${tone}`}>
      {STATUS_LABEL[status] ?? status}
    </span>
  )
}
