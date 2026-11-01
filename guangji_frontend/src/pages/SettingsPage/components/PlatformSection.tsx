import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Cookie } from 'lucide-react'
import toast from 'react-hot-toast'
import { getDownloaderCookie, updateDownloaderCookie } from '@/services/downloader'

const PLATFORMS = [
  { key: 'bilibili', label: '哔哩哔哩' },
  { key: 'youtube', label: 'YouTube' },
  { key: 'douyin', label: '抖音' },
  { key: 'kuaishou', label: '快手' },
]

export default function PlatformSection() {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState('')
  const [draft, setDraft] = useState('')

  const status = useQuery({
    queryKey: ['downloaders', 'status'],
    queryFn: async () => {
      const entries = await Promise.all(
        PLATFORMS.map(async platform => {
          const data = (await getDownloaderCookie(platform.key)) as unknown as { cookie?: string } | null
          return [platform.key, Boolean(data?.cookie)] as const
        })
      )
      return Object.fromEntries(entries) as Record<string, boolean>
    },
  })

  const save = useMutation({
    mutationFn: (platform: string) => updateDownloaderCookie({ platform, cookie: draft.trim() }),
    onSuccess: () => {
      toast.success('已保存 Cookie')
      setEditing('')
      setDraft('')
      queryClient.invalidateQueries({ queryKey: ['downloaders'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '保存失败'),
  })

  const clear = useMutation({
    mutationFn: (platform: string) => updateDownloaderCookie({ platform, cookie: '' }),
    onSuccess: () => {
      toast.success('已清除 Cookie')
      queryClient.invalidateQueries({ queryKey: ['downloaders'] })
    },
    onError: () => toast.error('清除失败'),
  })

  return (
    <section className="mt-5 rounded-[var(--radius-card)] border border-line bg-paper p-6">
      <h2 className="text-[15px] font-semibold">平台连接</h2>
      <p className="mt-1 text-[11px] text-muted">
        需要登录态的内容（高码率、会员视频）才需要 Cookie。Cookie 只保存在后端，不会出现在浏览器存储里。
      </p>

      <ul className="mt-3 flex flex-col divide-y divide-line">
        {PLATFORMS.map(platform => {
          const ready = status.data?.[platform.key]
          const isEditing = editing === platform.key
          return (
            <li key={platform.key} className="py-2.5">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[12px] text-ink">{platform.label}</span>
                <span className={`text-[11px] ${ready ? 'text-accent' : 'text-muted'}`}>
                  {status.isPending ? '读取中…' : ready ? '已配置' : '未配置'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (isEditing) {
                      setEditing('')
                      return
                    }
                    setEditing(platform.key)
                    setDraft('')
                  }}
                  aria-expanded={isEditing}
                  className="lib-focus ml-auto inline-flex items-center gap-1 rounded border border-line px-2 py-1 text-[11px] text-ink-soft hover:bg-accent-soft"
                >
                  <Cookie className="h-3.5 w-3.5" aria-hidden="true" />
                  {isEditing ? '收起' : ready ? '更新' : '设置'}
                </button>
                {ready && (
                  <button
                    type="button"
                    onClick={() => clear.mutate(platform.key)}
                    disabled={clear.isPending}
                    className="lib-focus rounded border border-line px-2 py-1 text-[11px] text-muted hover:bg-[#f7ece6] hover:text-warn disabled:opacity-50"
                  >
                    清除
                  </button>
                )}
              </div>

              {isEditing && (
                <div className="mt-2">
                  <textarea
                    value={draft}
                    onChange={event => setDraft(event.target.value)}
                    rows={3}
                    placeholder="粘贴 Cookie（浏览器开发者工具 → Network → 请求头 Cookie）"
                    aria-label={`${platform.label} Cookie`}
                    className="lib-scroll w-full resize-y rounded-[var(--radius-control)] border border-line bg-[#fafcf8] p-2 text-[11px] leading-relaxed"
                  />
                  <div className="mt-1.5 flex gap-2">
                    <button
                      type="button"
                      onClick={() => save.mutate(platform.key)}
                      disabled={!draft.trim() || save.isPending}
                      className="lib-focus rounded bg-accent px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50"
                    >
                      保存
                    </button>
                    <span className="text-[10px] text-muted">
                      仅用于下载该平台的原始内容，不会随收藏一起导出。
                    </span>
                  </div>
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
