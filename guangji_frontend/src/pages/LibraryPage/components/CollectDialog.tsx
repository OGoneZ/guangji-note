import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Link2 } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import LibrarySelect from '@/components/library/LibrarySelect'
import { createItem } from '@/services/library'
import type { LibraryCollection } from '@/types/library'

interface CollectDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  collections: LibraryCollection[]
  defaultCollectionId?: string
  onCollected?: (itemId: string) => void
}

export default function CollectDialog({
  open,
  onOpenChange,
  collections,
  defaultCollectionId = '',
  onCollected,
}: CollectDialogProps) {
  const queryClient = useQueryClient()
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [collectionId, setCollectionId] = useState(defaultCollectionId)
  const [error, setError] = useState('')

  useEffect(() => {
    if (open) {
      setUrl('')
      setTitle('')
      setCollectionId(defaultCollectionId)
      setError('')
    }
  }, [open, defaultCollectionId])

  const mutation = useMutation({
    mutationFn: createItem,
    onSuccess: data => {
      queryClient.invalidateQueries({ queryKey: ['library'] })
      toast.success(data.created ? '已加入收藏库' : '这条内容已在收藏库')
      onOpenChange(false)
      onCollected?.(data.item.id)
    },
    onError: (err: { msg?: string }) => {
      setError(err?.msg || '收藏失败，请稍后再试')
    },
  })

  function submit() {
    const value = url.trim()
    if (!value) {
      setError('请粘贴内容链接')
      return
    }
    setError('')
    mutation.mutate({
      url: value,
      title: title.trim(),
      collection_ids: collectionId ? [collectionId] : [],
    })
  }

  const collectionOptions = [
    { value: '__none__', label: '未分类' },
    ...collections.map(c => ({ value: c.id, label: c.name })),
  ]

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 border-line bg-paper p-6 sm:max-w-[560px]">
        <DialogHeader className="gap-1 text-left">
          <span className="text-[11px] font-semibold tracking-[2px] text-accent">保存有用的内容</span>
          <DialogTitle className="text-[22px] font-semibold text-ink">收进你的收藏库</DialogTitle>
          <DialogDescription className="text-[12px] text-muted">
            先收藏，再慢慢消化。本地归档和 AI 笔记可以之后单独补做。
          </DialogDescription>
        </DialogHeader>

        <div className="mt-5">
          <label htmlFor="collect-url" className="mb-1.5 block text-[12px] font-medium text-ink">
            内容链接
          </label>
          <div className="relative">
            <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#a5b0a3]" />
            <input
              id="collect-url"
              autoFocus
              value={url}
              onChange={e => {
                setUrl(e.target.value)
                setError('')
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') submit()
              }}
              placeholder="粘贴视频或文章链接"
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'collect-error' : undefined}
              className="lib-focus w-full rounded-[var(--radius-control)] border border-line bg-[#fafcf8] py-2.5 pl-9 pr-3 text-[13px] text-ink placeholder:text-[#a5b0a3]"
            />
          </div>
          {error && (
            <p id="collect-error" role="alert" className="mt-1.5 text-[11px] text-warn">
              {error}
            </p>
          )}
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-[1.4fr_1fr]">
          <div>
            <label htmlFor="collect-title" className="mb-1.5 block text-[12px] font-medium text-ink">
              标题 <span className="font-normal text-muted">（可选）</span>
            </label>
            <input
              id="collect-title"
              value={title}
              onChange={e => setTitle(e.target.value)}
              maxLength={500}
              placeholder="留空则先用链接"
              className="lib-focus w-full rounded-[var(--radius-control)] border border-line bg-[#fafcf8] px-3 py-2.5 text-[13px] text-ink placeholder:text-[#a5b0a3]"
            />
          </div>
          <div>
            <span className="mb-1.5 block text-[12px] font-medium text-ink">收藏夹</span>
            <LibrarySelect
              ariaLabel="收藏夹"
              value={collectionId || '__none__'}
              onChange={value => setCollectionId(value === '__none__' ? '' : value)}
              options={collectionOptions}
            />
          </div>
        </div>

        <p className="mt-4 rounded-md bg-[#f0f4ec] px-3 py-2.5 text-[11px] leading-relaxed text-[#6f7d6a]">
          收藏不依赖 AI 配置。链接暂不支持自动下载时，仍会先保存为收藏，不会丢失。
        </p>

        <DialogFooter className="mt-5 gap-2 sm:justify-end">
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="lib-focus rounded-[var(--radius-control)] border border-line px-4 py-2 text-[12px] text-ink-soft hover:bg-accent-soft"
          >
            取消
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={mutation.isPending}
            className="lib-focus inline-flex items-center gap-2 rounded-[var(--radius-control)] bg-accent px-4 py-2 text-[12px] font-medium text-white hover:bg-accent-strong disabled:opacity-60"
          >
            {mutation.isPending ? '正在加入…' : '加入收藏库'}
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
