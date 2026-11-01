import { useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Loader2, RotateCcw, XCircle } from 'lucide-react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { cancelJob, listJobs, retryJob } from '@/services/library'
import type { ArchiveJob } from '@/services/library'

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

const STAGE_LABEL: Record<string, string> = {
  queued: '等待处理',
  waiting_dependencies: '等待前置内容处理',
  downloading: '下载原始内容',
  verifying: '校验文件',
  fetching: '抓取页面',
  extracting: '提取正文',
  transcribing: '语音转写',
  summarizing: '生成笔记',
  retrying: '重新尝试',
  ready: '完成',
  failed: '失败',
  canceled: '已取消',
}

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

  const jobs = jobsQuery.data ?? []
  const counts = useMemo(() => {
    const active = jobs.filter(job => ACTIVE.includes(job.status)).length
    return { active, failed: jobs.filter(job => job.status === 'failed').length, total: jobs.length }
  }, [jobs])

  return (
    <div className="lib-scroll h-screen overflow-y-auto bg-canvas text-ink">
      <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-line bg-canvas/95 px-6 py-3 backdrop-blur">
        <Link
          to="/"
          className="lib-focus inline-flex items-center gap-2 rounded-md px-2 py-1.5 text-[12px] text-ink-soft hover:bg-accent-soft"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          返回收藏库
        </Link>
        <span className="ml-auto text-[11px] text-muted">
          进行中 {counts.active} · 失败 {counts.failed} · 共 {counts.total}
        </span>
      </header>

      <div className="mx-auto w-full max-w-[980px] px-6 py-7">
        <span className="text-[11px] font-semibold tracking-[2px] text-accent">QUEUE</span>
        <h1 className="mt-1.5 text-[28px] font-semibold tracking-[-0.5px]">处理队列</h1>
        <p className="mt-1 text-[12px] text-muted">
          归档、转写、笔记各自独立排队。取消只停止这一项，不会影响已经保存的收藏。
        </p>

        {jobsQuery.isPending ? (
          <div className="mt-8 flex items-center gap-2 text-[12px] text-muted">
            <Loader2 className="h-4 w-4 animate-spin" /> 正在读取任务…
          </div>
        ) : jobs.length === 0 ? (
          <p className="mt-8 rounded-[var(--radius-card)] border border-dashed border-line bg-paper px-5 py-10 text-center text-[12px] text-muted">
            队列是空的。收集内容时勾选「保存本地副本」或「AI 笔记」就会出现在这里。
          </p>
        ) : (
          <ul className="mt-6 flex flex-col gap-2">
            {jobs.map(job => {
              const active = ACTIVE.includes(job.status)
              return (
                <li
                  key={job.id}
                  className="rounded-[var(--radius-card)] border border-line bg-paper p-4"
                >
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] text-accent">
                      {KIND_LABEL[job.kind] ?? job.kind}
                    </span>
                    <StatusChip status={job.status} />
                    <span className="text-[12px] text-ink-soft">
                      {STAGE_LABEL[job.stage] ?? job.stage ?? ''}
                    </span>
                    <span className="ml-auto text-[10px] tabular-nums text-muted">
                      第 {job.attempts}/{job.max_attempts} 次 · {(job.created_at ?? '').slice(5, 16).replace('T', ' ')}
                    </span>
                  </div>

                  {job.error_message && (
                    <p className="mt-2 rounded bg-[#f7ece6] px-2.5 py-1.5 text-[11px] leading-relaxed text-warn">
                      {job.error_code ? `${job.error_code}：` : ''}
                      {job.error_message}
                    </p>
                  )}

                  <div className="mt-2.5 flex items-center gap-2">
                    <Link
                      to={`/items/${job.item_id}`}
                      className="lib-focus text-[11px] text-accent hover:underline"
                    >
                      查看内容
                    </Link>
                    {active && (
                      <button
                        type="button"
                        onClick={() => cancel.mutate(job.id)}
                        disabled={cancel.isPending || job.cancel_requested}
                        className="lib-focus ml-auto inline-flex items-center gap-1 rounded border border-line px-2 py-1 text-[11px] text-ink-soft hover:bg-[#f7ece6] hover:text-warn disabled:opacity-50"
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
                        className="lib-focus ml-auto inline-flex items-center gap-1 rounded border border-line px-2 py-1 text-[11px] text-ink-soft hover:bg-accent-soft disabled:opacity-50"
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
