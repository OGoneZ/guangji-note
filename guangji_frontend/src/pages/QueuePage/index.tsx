import { useEffect, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Loader2 } from 'lucide-react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import ReadError from '@/components/library/ReadError'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { processingStage, processingError, processingPercent } from '@/lib/processing'
import { cancelJob, getQueue, retryJob, type ArchiveJob, type QueueTab } from '@/services/library'

const TABS: { id: QueueTab; label: string; empty: string }[] = [
  { id: 'active', label: '进行中', empty: '当前没有进行中的任务。' },
  { id: 'attention', label: '需要处理', empty: '当前没有失败或已取消的任务。' },
  { id: 'history', label: '已完成', empty: '还没有已完成的任务。' },
]
const KINDS: Record<string, string> = { archive: '本地副本', transcript: '转写', note: 'AI 笔记' }

export default function QueuePage() {
  const client = useQueryClient()
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const scroller = useRef<HTMLElement>(null)
  const restored = useRef('')
  const focus = params.get('focus')
  const tab = TABS.find(option => option.id === params.get('tab')) ?? TABS[0]
  const offset = Math.max(0, Number.parseInt(params.get('offset') ?? '', 10) || 0)
  const query = useQuery({
    queryKey: ['library', 'queue', tab.id, offset],
    queryFn: () => getQueue(tab.id, offset),
    refetchInterval: tab.id === 'active' ? 2000 : 8000,
  })
  const action = useMutation({
    mutationFn: ({ id, cancel }: { id: string; cancel: boolean }) =>
      cancel ? cancelJob(id) : retryJob(id),
    onSuccess: (_, { cancel }) => {
      toast.success(cancel ? '已请求取消' : '已重新排队')
      void client.invalidateQueries({ queryKey: ['library'] })
    },
    onError: (error: { msg?: string }) => toast.error(error.msg || '操作失败，请重试'),
  })
  const scrollKey = `guangji.queue.scroll:${tab.id}:${offset}`
  const fromParams = new URLSearchParams(location.search)
  fromParams.delete('focus')
  const from = `/queue${fromParams.size ? `?${fromParams}` : ''}`
  useEffect(() => {
    if (!focus || !query.data || restored.current === location.key) return
    restored.current = location.key
    const scrollTop = Number(sessionStorage.getItem(scrollKey) ?? '0')
    scroller.current?.scrollTo({ top: scrollTop })
    scroller.current
      ?.querySelector<HTMLElement>(`[data-queue-item="${CSS.escape(focus)}"]`)
      ?.focus({ preventScroll: scrollTop > 0 })
  }, [focus, location.key, query.data, scrollKey])

  const nextOffset = query.data?.next_offset
  const groups = new Map<string, ArchiveJob[]>()
  for (const job of query.data?.jobs ?? []) {
    const group = groups.get(job.item_id) ?? []
    group.push(job)
    groups.set(job.item_id, group)
  }

  function go(nextTab: QueueTab, nextOffset = 0) {
    setParams({ tab: nextTab, ...(nextOffset ? { offset: String(nextOffset) } : {}) })
  }

  return (
    <main ref={scroller} className="lib-scroll bg-canvas text-ink h-dvh overflow-y-auto">
      <header className="border-line bg-canvas/95 sticky top-0 z-10 border-b px-4 py-2 backdrop-blur">
        <Link
          to="/"
          className="lib-focus lib-tap text-ink-soft inline-flex items-center gap-2 px-2 text-sm"
        >
          <ArrowLeft className="size-4" aria-hidden="true" /> 返回收藏库
        </Link>
      </header>
      <div className="mx-auto max-w-[980px] px-4 py-6 sm:px-6">
        <h1 className="text-2xl font-semibold">处理队列</h1>
        <p className="text-muted mt-1 text-sm">
          查看本地副本、转写和笔记的进度。处理时可以离开页面。
        </p>
        <div aria-label="任务状态" className="mt-4 flex flex-wrap gap-2">
          {TABS.map(option => (
            <button
              key={option.id}
              type="button"
              aria-pressed={option.id === tab.id}
              onClick={() => go(option.id)}
              className="lib-focus lib-tap border-line bg-paper aria-pressed:bg-accent-soft aria-pressed:text-accent rounded-lg border px-3 text-sm"
            >
              {option.label}
              {query.data && `（${query.data.counts[option.id]}）`}
            </button>
          ))}
        </div>
        {(query.isError || query.isPaused) && (
          <ReadError
            message={
              query.data ? '暂时无法更新队列，以下是上次读取的任务。' : '暂时无法读取处理队列。'
            }
            retry={() => void query.refetch()}
            pending={query.isFetching}
          />
        )}
        {query.isPending && !query.isPaused ? (
          <p role="status" className="text-muted mt-5 flex items-center gap-2 text-sm">
            <Loader2 className="size-4 animate-spin" /> 正在读取任务…
          </p>
        ) : (
          !query.isError &&
          !query.isPaused &&
          !groups.size && (
            <p className="bg-paper border-line text-muted mt-5 rounded-lg border p-5 text-sm">
              {tab.empty}
            </p>
          )
        )}
        <div className="mt-5 grid gap-4">
          {[...groups].map(([itemId, jobs]) => (
            <section key={itemId} className="border-line bg-paper rounded-xl border p-4">
              <h2 className="font-semibold [overflow-wrap:anywhere]">
                <Link
                  to={`/items/${itemId}`}
                  state={{ from }}
                  data-queue-item={itemId}
                  onClick={() =>
                    sessionStorage.setItem(scrollKey, String(scroller.current?.scrollTop ?? 0))
                  }
                  className="lib-focus text-accent hover:underline"
                >
                  {jobs[0].item_title || '查看收藏'}
                </Link>
              </h2>
              <ul className="divide-line mt-2 divide-y">
                {jobs.map(job => {
                  const title = KINDS[job.kind] ?? job.kind
                  const percent = processingPercent(job)
                  const running = job.status === 'running'
                  const active = running || job.status === 'queued'
                  const configError =
                    /cookie|凭证|登录|供应商|模型|api.key|unauthorized|asr|语音|转写|连接/i.test(
                      job.error_message
                    )
                  return (
                    <li key={job.id} className="py-3">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                        <span className="font-medium">{title}</span>
                        <span className="text-muted text-xs">
                          {job.cancel_requested
                            ? '正在取消…'
                            : (processingStage(job.stage, job.progress) ?? job.stage)}
                        </span>
                        {running && percent !== undefined && (
                          <span className="text-accent text-xs tabular-nums">
                            {Math.round(percent)}%
                          </span>
                        )}
                        <span className="text-muted ml-auto text-xs">
                          {job.created_at && new Date(job.created_at).toLocaleString('zh-CN')}
                        </span>
                      </div>
                      {running && (
                        <progress
                          aria-label={`${title}进度`}
                          max={100}
                          value={percent}
                          className="processing-progress mt-2 h-1.5 w-full"
                        />
                      )}
                      {job.error_message && !active && (
                        <p className="text-warn mt-2 text-xs [overflow-wrap:anywhere]">
                          {processingError(job.error_message)}
                        </p>
                      )}
                      <div className="mt-1 flex flex-wrap items-center justify-end gap-3 text-xs">
                        {configError && job.status === 'failed' && (
                          <Link
                            to={
                              job.kind === 'archive'
                                ? '/settings#platforms'
                                : job.kind === 'transcript'
                                  ? '/settings#transcriber'
                                  : '/settings#ai'
                            }
                            state={{ from }}
                            className="lib-focus lib-tap text-accent inline-flex items-center underline"
                          >
                            检查设置
                          </Link>
                        )}
                        {active ? (
                          <Dialog>
                            <DialogTrigger
                              disabled={job.cancel_requested || action.isPending}
                              className="lib-focus lib-tap text-warn px-2 disabled:opacity-40"
                            >
                              取消任务
                            </DialogTrigger>
                            <DialogContent className="bg-paper">
                              <DialogTitle>取消{title}任务</DialogTitle>
                              <DialogDescription>
                                收藏和已保存的结果会保留。依赖这个任务的步骤可能需要重新处理。
                              </DialogDescription>
                              <div className="flex justify-end gap-2">
                                <DialogClose className="lib-focus lib-tap border-line rounded border px-3">
                                  继续处理
                                </DialogClose>
                                <DialogClose
                                  disabled={action.isPending}
                                  onClick={() => action.mutate({ id: job.id, cancel: true })}
                                  className="lib-focus lib-tap bg-warn rounded px-3 text-white"
                                >
                                  确认取消
                                </DialogClose>
                              </div>
                            </DialogContent>
                          </Dialog>
                        ) : (
                          (job.status === 'failed' || job.status === 'canceled') && (
                            <button
                              type="button"
                              disabled={action.isPending}
                              onClick={() => action.mutate({ id: job.id, cancel: false })}
                              className="lib-focus lib-tap text-accent px-2 underline disabled:opacity-40"
                            >
                              {job.kind === 'transcript'
                                ? '重试转写'
                                : job.kind === 'archive'
                                  ? '重试保存副本'
                                  : '重试生成 AI 笔记'}
                            </button>
                          )
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
        </div>
        <div className="mt-4 flex gap-3 text-sm">
          {offset > 0 && (
            <button
              type="button"
              className="lib-focus lib-tap text-accent underline"
              onClick={() => go(tab.id, Math.max(0, offset - 25))}
            >
              上一页
            </button>
          )}
          {nextOffset != null && (
            <button
              type="button"
              className="lib-focus lib-tap text-accent underline"
              onClick={() => go(tab.id, nextOffset)}
            >
              下一页
            </button>
          )}
        </div>
      </div>
    </main>
  )
}
