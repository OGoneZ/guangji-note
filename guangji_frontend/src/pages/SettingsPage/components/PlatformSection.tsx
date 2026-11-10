import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Cookie } from 'lucide-react'
import toast from 'react-hot-toast'
import ReadError from '@/components/library/ReadError'
import {
  clearPlatformCookie,
  getPlatforms,
  getProxy,
  saveProxy,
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
  const [clearing, setClearing] = useState('')

  const platformsQuery = useQuery({ queryKey: ['settings', 'platforms'], queryFn: getPlatforms })
  const proxyQuery = useQuery({ queryKey: ['settings', 'proxy'], queryFn: getProxy })
  const [proxyUrl, setProxyUrl] = useState('')
  const [proxyEnabled, setProxyEnabled] = useState(false)
  const [proxyReady, setProxyReady] = useState(false)

  useEffect(() => {
    if (!proxyQuery.data || proxyReady) return
    setProxyUrl(proxyQuery.data.url)
    setProxyEnabled(proxyQuery.data.enabled)
    setProxyReady(true)
  }, [proxyQuery.data, proxyReady])

  const proxyMutation = useMutation({
    mutationFn: () => saveProxy({ enabled: proxyEnabled, url: proxyUrl.trim() }),
    onSuccess: () => {
      toast.success('代理设置已保存')
      queryClient.invalidateQueries({ queryKey: ['settings', 'proxy'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '保存失败'),
  })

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
      setClearing('')
      queryClient.invalidateQueries({ queryKey: ['settings', 'platforms'] })
    },
    onError: () => toast.error('清除失败'),
  })

  return (
    <section
      id="platforms"
      className="border-line bg-paper mt-5 rounded-[var(--radius-card)] border p-6"
    >
      <h2 className="text-[15px] font-semibold">平台连接与网络</h2>
      <p className="text-muted mt-1 text-[11px]">
        需要登录态的内容（高码率、会员视频）才需要 Cookie。Cookie
        只保存在后端，页面只能看到是否已配置。
      </p>

      <details className="text-muted mt-3 text-xs">
        <summary className="lib-focus cursor-pointer">如何获取登录信息？</summary>
        <p className="mt-2 leading-relaxed">
          先在对应网站登录。可在浏览器扩展的「平台连接」中同步登录信息；也可打开浏览器开发者工具 →
          Network，选择网站请求，复制请求头中的 Cookie。保存后可回到原内容重试。
        </p>
      </details>
      {(platformsQuery.isError || platformsQuery.isPaused) && (
        <ReadError
          message="无法读取平台连接状态，请重试后再编辑。"
          retry={() => void platformsQuery.refetch()}
          pending={platformsQuery.isFetching}
        />
      )}
      {platformsQuery.isPending && !platformsQuery.isPaused && (
        <p role="status" className="mt-3 text-sm">
          正在读取平台连接…
        </p>
      )}
      <fieldset
        disabled={platformsQuery.isError || platformsQuery.isPaused || platformsQuery.isPending}
        className="min-w-0"
      >
        <ul className="divide-line mt-3 flex flex-col divide-y">
          {(platformsQuery.data ?? []).map(platform => {
            const isEditing = editing === platform.platform
            return (
              <li key={platform.platform} className="py-2.5">
                <div className="flex items-center gap-3">
                  <span className="text-ink text-[12px]">
                    {LABELS[platform.platform] ?? platform.platform}
                  </span>
                  <span
                    className={`text-[11px] ${platform.configured ? 'text-accent' : 'text-muted'}`}
                  >
                    {platformsQuery.isPending
                      ? '读取中…'
                      : platform.configured
                        ? '已配置'
                        : '未配置'}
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
                    className="lib-focus border-line text-ink-soft hover:bg-accent-soft ml-auto inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px]"
                  >
                    <Cookie className="h-3.5 w-3.5" aria-hidden="true" />
                    {isEditing ? '收起' : platform.configured ? '更新' : '设置'}
                  </button>
                  {platform.configured && (
                    <button
                      type="button"
                      onClick={() => setClearing(platform.platform)}
                      disabled={clear.isPending}
                      className="lib-focus border-line text-muted hover:text-warn rounded border px-2 py-1 text-[11px] hover:bg-[#f7ece6] disabled:opacity-50"
                    >
                      清除
                    </button>
                  )}
                </div>

                {clearing === platform.platform && (
                  <div role="alert" className="mt-2 text-xs">
                    清除 {LABELS[platform.platform]} 的登录信息？
                    <div className="mt-2 flex gap-4">
                      <button
                        type="button"
                        disabled={clear.isPending}
                        className="lib-focus text-warn"
                        onClick={() => clear.mutate(platform.platform)}
                      >
                        确认清除
                      </button>
                      <button type="button" className="lib-focus" onClick={() => setClearing('')}>
                        取消
                      </button>
                    </div>
                  </div>
                )}
                {isEditing && (
                  <div className="mt-2">
                    <textarea
                      value={draft}
                      onChange={event => setDraft(event.target.value)}
                      rows={3}
                      placeholder="粘贴 Cookie（开发者工具 → Network → 请求头 Cookie）"
                      aria-label={`${LABELS[platform.platform] ?? platform.platform} Cookie`}
                      className="lib-scroll border-line w-full resize-y rounded-[var(--radius-control)] border bg-[#fafcf8] p-2 text-[11px] leading-relaxed"
                    />
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => save.mutate(platform.platform)}
                        disabled={!draft.trim() || save.isPending}
                        className="lib-focus bg-accent rounded px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50"
                      >
                        保存
                      </button>
                      <span className="text-muted text-[10px]">
                        仅用于下载原始内容，不会随收藏导出，也不会回显到页面。
                      </span>
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      </fieldset>

      <div className="border-line mt-4 border-t pt-3">
        <p className="text-ink mb-1 text-[12px] font-medium">网络代理</p>
        <p className="text-muted mb-2 text-[11px]">
          用于后端下载、模型调用及启用代理的语音服务。当前生效：
          {proxyQuery.data?.effective ? proxyQuery.data.effective : '未启用'}
        </p>
        {(proxyQuery.isError || proxyQuery.isPaused) && (
          <ReadError
            message="无法读取网络代理配置，请重试后再编辑。"
            retry={() => void proxyQuery.refetch()}
            pending={proxyQuery.isFetching}
          />
        )}
        <fieldset
          disabled={
            proxyQuery.isError || proxyQuery.isPaused || !proxyReady || proxyMutation.isPending
          }
          className="flex min-w-0 flex-wrap items-center gap-2"
        >
          <label className="text-ink flex items-center gap-1.5 text-[11px]">
            <input
              type="checkbox"
              checked={proxyEnabled}
              onChange={event => setProxyEnabled(event.target.checked)}
              className="h-4 w-4 accent-[var(--color-accent)]"
            />
            启用代理
          </label>
          <input
            value={proxyUrl}
            onChange={event => setProxyUrl(event.target.value)}
            placeholder="http://127.0.0.1:7890"
            aria-label="代理地址"
            className="lib-focus border-line min-w-[200px] flex-1 rounded-[var(--radius-control)] border bg-[#fafcf8] px-2.5 py-1.5 text-[12px]"
          />
          <button
            type="button"
            onClick={() => proxyMutation.mutate()}
            disabled={proxyMutation.isPending}
            className="lib-focus border-line text-ink-soft hover:bg-accent-soft rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px] disabled:opacity-50"
          >
            保存代理
          </button>
        </fieldset>
      </div>
    </section>
  )
}
