import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowUpRight, HardDrive, Loader2, ShieldCheck, Trash2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import LibrarySelect from '@/components/library/LibrarySelect'
import request from '@/utils/request'
import { getFacets, getPreferences, getStorage, purgeTrash, trashPreview, updatePreferences } from '@/services/library'
import { queryKeys } from '@/lib/queryClient'
import { useViewPreferences } from '@/hooks/useViewPreferences'

const PLATFORMS = [
  { key: 'bilibili', label: '哔哩哔哩' },
  { key: 'youtube', label: 'YouTube' },
  { key: 'douyin', label: '抖音' },
  { key: 'kuaishou', label: '快手' },
]

const ADVANCED_LINKS = [
  { to: '/settings/system/model', title: 'AI 模型与提供商', hint: '模型、密钥与提供商管理' },
  { to: '/settings/system/transcriber', title: '语音转写引擎', hint: '字幕优先级、本地或在线转写' },
  { to: '/settings/system/download', title: '下载器与代理', hint: '平台 Cookie、代理与清晰度' },
]

function gb(bytes: number | undefined): string {
  if (!bytes) return '—'
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export default function SettingsPage() {
  const queryClient = useQueryClient()
  const facets = useQuery({ queryKey: queryKeys.facets(), queryFn: getFacets })
  const storage = useQuery({ queryKey: ['library', 'storage'], queryFn: getStorage, retry: false })
  const preferences = useQuery({ queryKey: ['library', 'preferences'], queryFn: getPreferences })
  const preview = useQuery({ queryKey: ['library', 'trash-preview'], queryFn: trashPreview })
  const { preferences: view, update: updateView } = useViewPreferences()

  const cookieStatus = useQuery({
    queryKey: ['library', 'cookies'],
    queryFn: async () => {
      const entries = await Promise.all(
        PLATFORMS.map(async platform => {
          const data = await request
            .get(`/get_downloader_cookie/${platform.key}`, { suppressToast: true })
            .catch(() => null)
          return [platform.key, Boolean(data)] as const
        })
      )
      return Object.fromEntries(entries) as Record<string, boolean>
    },
  })

  const savePreferences = useMutation({
    mutationFn: updatePreferences,
    onSuccess: () => {
      toast.success('偏好已保存')
      queryClient.invalidateQueries({ queryKey: ['library', 'preferences'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '保存失败'),
  })

  const purge = useMutation({
    mutationFn: purgeTrash,
    onSuccess: result => {
      toast.success(`回收站已清空（${result.items} 条）`)
      queryClient.invalidateQueries({ queryKey: ['library'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '清空失败'),
  })

  const prefs = preferences.data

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

      <div className="mx-auto w-full max-w-[900px] px-6 py-8">
        <span className="text-[11px] font-semibold tracking-[2px] text-accent">SETTINGS</span>
        <h1 className="mt-1.5 text-[28px] font-semibold tracking-[-0.5px]">设置与存储</h1>
        <p className="mt-1 text-[13px] text-muted">收藏与阅读是基础能力，AI 与归档是可选能力，彼此不影响。</p>

        <section className="mt-8 rounded-[var(--radius-card)] border border-line bg-paper p-6">
          <h2 className="text-[15px] font-semibold">收藏库概览</h2>
          <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-5">
            {[
              { label: '全部收藏', value: facets.data?.total },
              { label: '本地已归档', value: facets.data?.archived },
              { label: '星标', value: facets.data?.starred },
              { label: '稍后看', value: facets.data?.later },
              { label: '回收站', value: facets.data?.trashed },
            ].map(entry => (
              <div key={entry.label}>
                <div className="text-[22px] font-semibold tabular-nums text-ink">{entry.value ?? '—'}</div>
                <div className="text-[11px] text-muted">{entry.label}</div>
              </div>
            ))}
          </div>
        </section>

        <section className="mt-5 rounded-[var(--radius-card)] border border-line bg-paper p-6">
          <h2 className="text-[15px] font-semibold">内容与归档</h2>
          <p className="mt-1 text-[11px] text-muted">这些默认值决定「收集内容」弹窗的初始勾选，随时可以单次覆盖。</p>

          <div className="mt-4 divide-y divide-line">
            <label className="flex items-center justify-between gap-4 py-3">
              <span>
                <span className="block text-[12px] text-ink">默认保存本地副本</span>
                <span className="block text-[11px] text-muted">收集时自动排队归档，通过校验才显示已归档</span>
              </span>
              <input
                type="checkbox"
                checked={Boolean(prefs?.archive_on_collect)}
                disabled={!prefs}
                onChange={event => savePreferences.mutate({ archive_on_collect: event.target.checked })}
                className="h-4 w-4 accent-[var(--color-accent)]"
              />
            </label>

            <label className="flex items-center justify-between gap-4 py-3">
              <span>
                <span className="block text-[12px] text-ink">默认生成 AI 笔记</span>
                <span className="block text-[11px] text-muted">需要已配置模型；失败不影响收藏</span>
              </span>
              <input
                type="checkbox"
                checked={Boolean(prefs?.note_on_collect)}
                disabled={!prefs}
                onChange={event => savePreferences.mutate({ note_on_collect: event.target.checked })}
                className="h-4 w-4 accent-[var(--color-accent)]"
              />
            </label>

            <div className="flex items-center justify-between gap-4 py-3">
              <span>
                <span className="block text-[12px] text-ink">默认笔记风格</span>
                <span className="block text-[11px] text-muted">收集时若勾选笔记，按这个风格生成</span>
              </span>
              <div className="w-[180px]">
                <LibrarySelect
                  ariaLabel="默认笔记风格"
                  value={prefs?.note_style || '__default__'}
                  onChange={value => savePreferences.mutate({ note_style: value === '__default__' ? '' : value })}
                  options={[
                    { value: '__default__', label: '默认风格' },
                    { value: '结构化笔记', label: '结构化笔记' },
                    { value: '简明摘要', label: '简明摘要' },
                    { value: '学习卡片', label: '学习卡片' },
                  ]}
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 py-3">
              <span>
                <span className="block text-[12px] text-ink">归档画质上限</span>
                <span className="block text-[11px] text-muted">由后端环境变量 LIBRARY_ARCHIVE_MAX_HEIGHT 决定</span>
              </span>
              <span className="text-[12px] tabular-nums text-ink-soft">
                {storage.data ? `${storage.data.max_height}p` : '—'}
              </span>
            </div>
          </div>
        </section>

        <section className="mt-5 rounded-[var(--radius-card)] border border-line bg-paper p-6">
          <h2 className="text-[15px] font-semibold">阅读与观看</h2>
          <div className="mt-4 divide-y divide-line">
            <div className="flex items-center justify-between gap-4 py-3">
              <span className="text-[12px] text-ink">收藏库密度</span>
              <div className="w-[180px]">
                <LibrarySelect
                  ariaLabel="收藏库密度"
                  value={view.density}
                  onChange={value => updateView({ density: value as 'comfortable' | 'compact' })}
                  options={[
                    { value: 'comfortable', label: '舒适', description: '大封面与宽松留白' },
                    { value: 'compact', label: '紧凑', description: '一屏内看到更多收藏' },
                  ]}
                />
              </div>
            </div>
            <div className="flex items-center justify-between gap-4 py-3">
              <span className="text-[12px] text-ink">阅读字号</span>
              <div className="w-[180px]">
                <LibrarySelect
                  ariaLabel="阅读字号"
                  value={view.readingSize}
                  onChange={value => updateView({ readingSize: value as 'normal' | 'large' })}
                  options={[
                    { value: 'normal', label: '标准', description: '适合常规阅读' },
                    { value: 'large', label: '大字', description: '更舒适的阅读字号' },
                  ]}
                />
              </div>
            </div>
          </div>
        </section>

        <section className="mt-5 rounded-[var(--radius-card)] border border-line bg-paper p-6">
          <h2 className="text-[15px] font-semibold">平台连接</h2>
          <p className="mt-1 text-[11px] text-muted">需要登录态的内容（如 B 站高码率、YouTube 会员）才需要配置 Cookie。</p>
          <ul className="mt-3 flex flex-col divide-y divide-line">
            {PLATFORMS.map(platform => {
              const ready = cookieStatus.data?.[platform.key]
              return (
                <li key={platform.key} className="flex items-center justify-between gap-4 py-2.5">
                  <span className="text-[12px] text-ink">{platform.label}</span>
                  <span className={`text-[11px] ${ready ? 'text-accent' : 'text-muted'}`}>
                    {cookieStatus.isPending ? '读取中…' : ready ? '已配置 Cookie' : '未配置'}
                  </span>
                </li>
              )
            })}
          </ul>
          <Link
            to="/settings/system/download"
            className="lib-focus mt-3 inline-flex items-center gap-1 text-[11px] text-accent hover:underline"
          >
            管理平台 Cookie 与代理
            <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
          </Link>
        </section>

        <section className="mt-5 rounded-[var(--radius-card)] border border-line bg-paper p-6">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold">
            <HardDrive className="h-4 w-4 text-accent" aria-hidden="true" />
            存储与安全
          </h2>

          {storage.isError ? (
            <div role="alert" className="mt-3 rounded-md bg-[#f7ece6] px-3 py-2.5 text-[11px] text-warn">
              归档目录当前不可访问。请检查存储挂载或权限；已有收藏不受影响。
            </div>
          ) : (
            <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
              {[
                { label: '已归档文件', value: storage.data ? `${storage.data.archived_files}` : '—' },
                { label: '归档占用', value: gb(storage.data?.archived_bytes) },
                { label: '剩余空间', value: gb(storage.data?.free_bytes) },
                { label: '归档画质上限', value: storage.data ? `${storage.data.max_height}p` : '—' },
              ].map(entry => (
                <div key={entry.label}>
                  <dt className="text-[11px] text-muted">{entry.label}</dt>
                  <dd className="mt-0.5 text-[16px] font-semibold tabular-nums text-ink">{entry.value}</dd>
                </div>
              ))}
            </dl>
          )}

          {storage.data && (
            <p className="mt-4 break-all rounded-md bg-[#f0f4ec] px-3 py-2 text-[11px] text-[#6f7d6a]">
              归档目录：{storage.data.archive_root}
            </p>
          )}

          <div className="mt-5 border-t border-line pt-4">
            <h3 className="flex items-center gap-2 text-[12px] font-medium text-ink">
              <ShieldCheck className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              回收站
            </h3>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">
              收藏的删除只是移入回收站。清空会同时删除这些内容在本地归档目录里的文件，不可恢复。
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-ink-soft">
              {preview.isPending ? (
                <span className="inline-flex items-center gap-1.5 text-muted">
                  <Loader2 className="h-3 w-3 animate-spin" /> 统计中…
                </span>
              ) : (
                <span>
                  {preview.data?.items ?? 0} 条内容 · {preview.data?.files ?? 0} 个文件 · {gb(preview.data?.bytes)}
                </span>
              )}
              <button
                type="button"
                disabled={!preview.data?.items || purge.isPending}
                onClick={() => {
                  if (!window.confirm(`确定清空回收站的 ${preview.data?.items} 条内容和本地文件？此操作不可恢复。`)) return
                  purge.mutate()
                }}
                className="lib-focus ml-auto inline-flex items-center gap-1 rounded border border-line px-2 py-1 text-warn hover:bg-[#f7ece6] disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                清空回收站
              </button>
            </div>
          </div>
        </section>

        <section className="mt-5 rounded-[var(--radius-card)] border border-line bg-paper p-6">
          <h2 className="text-[15px] font-semibold">高级配置</h2>
          <p className="mt-1 text-[11px] text-muted">这些页面仍是旧版设置界面，会在后续阶段并入这里。</p>
          <div className="mt-3 flex flex-col divide-y divide-line">
            {ADVANCED_LINKS.map(entry => (
              <Link
                key={entry.to}
                to={entry.to}
                className="lib-focus flex items-center justify-between gap-4 py-3 hover:text-accent"
              >
                <span>
                  <span className="block text-[12px] font-medium">{entry.title}</span>
                  <span className="block text-[11px] text-muted">{entry.hint}</span>
                </span>
                <ArrowUpRight className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
              </Link>
            ))}
          </div>
        </section>
      </div>
    </div>
  )
}
