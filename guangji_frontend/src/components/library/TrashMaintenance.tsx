import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { purgeTrash, trashPreview, type TrashPreview } from '@/services/library'
import ReadError from './ReadError'

function describe(preview: TrashPreview) {
  const size =
    preview.bytes >= 1024 ** 3
      ? `${(preview.bytes / 1024 ** 3).toFixed(2)} GB`
      : `${(preview.bytes / 1024 ** 2).toFixed(1)} MB`
  return `${preview.items} 条内容 · ${preview.files} 个文件 · ${size}`
}

export default function TrashMaintenance() {
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const [confirmedPreview, setConfirmedPreview] = useState<TrashPreview>()
  const preview = useQuery({ queryKey: ['library', 'trash-preview'], queryFn: trashPreview })
  const purge = useMutation({
    mutationFn: purgeTrash,
    onSuccess: result => {
      setOpen(false)
      setConfirmedPreview(undefined)
      toast.success(
        result.remaining
          ? `已删除 ${result.items} 条，另有 ${result.remaining} 条文件未能删除`
          : `已清空回收站（${result.items} 条）`
      )
      void client.invalidateQueries({ queryKey: ['library'] })
    },
    onError: (error: { msg?: string }) => {
      setOpen(false)
      setConfirmedPreview(undefined)
      toast.error(error.msg || '清空失败，请重新确认范围')
      void preview.refetch()
    },
  })

  return (
    <>
      {preview.isError ? (
        <ReadError
          message="无法统计回收站，暂时不能清空。"
          retry={() => void preview.refetch()}
          pending={preview.isFetching}
        />
      ) : (
        <div className="text-muted mt-3 flex flex-wrap items-center gap-3 text-xs">
          <span>{preview.data ? describe(preview.data) : '正在统计回收站…'}</span>
          <Dialog
            open={open}
            onOpenChange={async next => {
              if (purge.isPending) return
              setOpen(next)
              setConfirmedPreview(undefined)
              if (next) {
                const result = await preview.refetch()
                setConfirmedPreview(result.isSuccess ? result.data : undefined)
              }
            }}
          >
            <DialogTrigger
              disabled={!preview.data?.items || preview.isFetching}
              className="lib-focus lib-tap border-line text-warn ml-auto inline-flex items-center gap-1 rounded border px-3 disabled:opacity-40"
            >
              <Trash2 className="size-4" aria-hidden="true" /> 清空回收站
            </DialogTrigger>
            <DialogContent className="bg-paper" showCloseButton={false}>
              <DialogTitle>永久清空回收站</DialogTitle>
              <DialogDescription>
                {preview.isFetching
                  ? '正在核对清空范围…'
                  : confirmedPreview
                    ? `即将永久删除 ${describe(confirmedPreview)}。此操作不可恢复。`
                    : '未能核对清空范围，请关闭后重试。'}
              </DialogDescription>
              <div className="flex justify-end gap-2">
                <DialogClose
                  disabled={purge.isPending}
                  className="lib-focus lib-tap border-line rounded border px-3"
                >
                  取消
                </DialogClose>
                <button
                  type="button"
                  disabled={
                    !confirmedPreview?.items ||
                    !confirmedPreview.snapshot ||
                    preview.isFetching ||
                    purge.isPending
                  }
                  onClick={() => confirmedPreview && purge.mutate(confirmedPreview.snapshot)}
                  className="lib-focus lib-tap bg-warn rounded px-3 text-white disabled:opacity-50"
                >
                  {purge.isPending ? '正在清空…' : '确认永久删除'}
                </button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
      )}
    </>
  )
}
