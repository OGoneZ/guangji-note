import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Cookie } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  clearPlatformCookie,
  getPlatforms,
  setPlatformCookie,
} from '@/services/settings'

const LABELS: Record<string, string> = {
  bilibili: '哔哩哔哩',
  youtube: 'YouTube',
  douyin: '抖音',
  kuaishou: '快手',
}

export default function PlatformSection() {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState('')
  const [draft, setDraft] = useState('')

  const platformsQuery = useQuery({ queryKey: ['settings', 'platforms'], queryFn: getPlatforms })

  const save = useMutation({
    mutationFn: (platform: string) => setPlatformCookie(platform, draft.trim()),
    onSuccess: () => {
      toast.success('已保存 Cookie')
      setEditing('')
      setDraft('')
      queryClient.invalidateQueries({ queryKey: ['settings', 'platforms'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '保存失败'),
  })

  const clear = useMutation({
    mutationFn: (platform: string) => clearPlatformCookie(platform),
    onSuccess: () => {
      toast.success('已清除 Cookie')
      queryClient.invalidateQueries({ queryKey: ['settings', 'platforms'] })
    },
    onError: () => toast.error('清除失败'),
  })

  return (
    <section className="mt-5 rounded-[var(--radius-card)] border border-line bg-paper p-6">
      <h2 className="text-[15px] font-semibold">平台连接</h2>
      <p className="mt-1 text-[11px] text-muted">
        需要登录态的内容（高码率、会员视频）才需要 Cookie。Cookie 只保存在后端，页面只能看到是否已配置。
      </p>

      <ul className="mt-3 flex flex-col divide-y divide-line">
        {(platformsQuery.data ?? []).map(platform => {
          const isEditing = editing === platform.platform
          return (
            <li key={platform.platform} className="py-2.5">
              <div className="flex items-center gap-3">
                <span className="text-[12px] text-ink">{LABELS[platform.platform] ?? platform.platform}</span>
                <span className={`text-[11px] ${platform.configured ? 'text-accent' : 'text-muted'}`}>
                  {platformsQuery.isPending ? '读取中…' : platform.configured ? '已配置' : '未配置'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (isEditing) {
                      setEditing('')
                      return
                    }
                    setEditing(platform.platform)
                    setDraft('')
                  }}
                  aria-expanded={isEditing}
                  className="lib-focus ml-auto inline-flex items-center gap-1 rounded border border-line px-2 py-1 text-[11px] text-ink-soft hover:bg-accent-soft"
                >
                  <Cookie className="h-3.5 w-3.5" aria-hidden="true" />
                  {isEditing ? '收起' : platform.configured ? '更新' : '设置'}
                </button>
                {platform.configured && (
                  <button
                    type="button"
                    onClick={() => clear.mutate(platform.platform)}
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
                    placeholder="粘贴 Cookie（开发者工具 → Network → 请求头 Cookie）"
                    aria-label={`${LABELS[platform.platform] ?? platform.platform} Cookie`}
                    className="lib-scroll w-full resize-y rounded-[var(--radius-control)] border border-line bg-[#fafcf8] p-2 text-[11px] leading-relaxed"
                  />
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => save.mutate(platform.platform)}
                      disabled={!draft.trim() || save.isPending}
                      className="lib-focus rounded bg-accent px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50"
                    >
                      保存
                    </button>
                    <span className="text-[10px] text-muted">
                      仅用于下载原始内容，不会随收藏导出，也不会回显到页面。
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
