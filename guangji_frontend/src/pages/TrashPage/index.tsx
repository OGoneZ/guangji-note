import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Loader2, RotateCcw, Trash2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { listItems, purgeTrash, restoreItem, trashPreview } from '@/services/library'

export default function TrashPage() {
  const queryClient = useQueryClient()

  const trashedQuery = useQuery({
    queryKey: ['library', 'trash'],
    queryFn: () => listItems({ trashed: true, limit: 100 }),
  })
  const preview = useQuery({ queryKey: ['library', 'trash-preview'], queryFn: trashPreview })

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['library'] })
    queryClient.invalidateQueries({ queryKey: ['library', 'trash'] })
    queryClient.invalidateQueries({ queryKey: ['library', 'trash-preview'] })
  }

  const restore = useMutation({
    mutationFn: restoreItem,
    onSuccess: () => {
      toast.success('已恢复到收藏库')
      invalidate()
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '恢复失败'),
  })

  const purge = useMutation({
    mutationFn: purgeTrash,
    onSuccess: result => {
      toast.success(`已清空回收站（${result.items} 条）`)
      invalidate()
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '清空失败'),
  })

  const items = trashedQuery.data?.items ?? []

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
      </header>

      <div className="mx-auto w-full max-w-[900px] px-6 py-7">
        <span className="text-[11px] font-semibold tracking-[2px] text-accent">TRASH</span>
        <h1 className="mt-1.5 text-[28px] font-semibold tracking-[-0.5px]">回收站</h1>
        <p className="mt-1 text-[12px] text-muted">
          删除收藏只是移到这里，可以随时恢复。清空会连本地归档文件一起删除，不可恢复。
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-3 text-[11px] text-muted">
          <span>{items.length} 条内容</span>
          <span>
            {preview.isPending ? '统计中…' : `${preview.data?.files ?? 0} 个文件 · ${(((preview.data?.bytes ?? 0) / 1024 / 1024)).toFixed(1)} MB`}
          </span>
          <button
            type="button"
            disabled={!items.length || purge.isPending}
            onClick={() => {
              if (!window.confirm(`确定清空回收站的 ${items.length} 条内容和本地文件？此操作不可恢复。`)) return
              purge.mutate()
            }}
            className="lib-focus ml-auto inline-flex items-center gap-1 rounded border border-line px-2.5 py-1.5 text-warn hover:bg-[#f7ece6] disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            清空回收站
          </button>
        </div>

        {trashedQuery.isPending ? (
          <div className="mt-8 flex items-center gap-2 text-[12px] text-muted">
            <Loader2 className="h-4 w-4 animate-spin" /> 正在读取…
          </div>
        ) : items.length === 0 ? (
          <p className="mt-6 rounded-[var(--radius-card)] border border-dashed border-line bg-paper px-5 py-10 text-center text-[12px] text-muted">
            回收站是空的。
          </p>
        ) : (
          <ul className="mt-6 flex flex-col gap-2">
            {items.map(item => (
              <li
                key={item.id}
                className="flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-line bg-paper p-3"
              >
                <span className="rounded bg-[#eef1eb] px-1.5 py-0.5 text-[10px] text-muted">
                  {item.kind === 'video' ? '视频' : item.kind === 'article' ? '文章' : '链接'}
                </span>
                <span className="min-w-0 flex-1 truncate text-[12px] text-ink">{item.title}</span>
                <span className="text-[10px] text-muted">
                  {item.trashed_at ? item.trashed_at.slice(0, 10) : ''}
                </span>
                <button
                  type="button"
                  onClick={() => restore.mutate(item.id)}
                  disabled={restore.isPending}
                  className="lib-focus inline-flex items-center gap-1 rounded border border-line px-2 py-1 text-[11px] text-ink-soft hover:bg-accent-soft disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  恢复
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
